import type { HttpMethod } from './config/index.js';
import { renderRequest } from './render.js';
import type { HttpTool } from './tool.js';
import type {
  ExecuteOptions,
  ExecutionError,
  ExecutionErrorCode,
  ExecutionResult,
  HttpToolResponse,
} from './types/response.js';

/** The default of `mcp.mcp_servers.timeout_ms`. */
export const DEFAULT_TIMEOUT_MS = 30_000;

/** 10 MiB. Generous for any API answer, and still a ceiling on what one call can load in memory. */
export const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

export const MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const fail = (code: ExecutionErrorCode, message: string, extra: Partial<ExecutionError> = {}): ExecutionResult => ({
  ok: false,
  error: { code, message, ...extra },
});

const lowerCaseKeys = (headers: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));

/** The fetch rules for which redirects turn the request into a body-less GET. */
function methodAfterRedirect(status: number, method: HttpMethod): HttpMethod {
  if (status === 303 && method !== 'GET') return 'GET';
  if ((status === 301 || status === 302) && method === 'POST') return 'GET';
  return method;
}

/** Errors are text in every runtime, but Node hides the useful part (`ECONNREFUSED`) in `cause`. */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? `: ${error.cause.message}` : '';
  return `${error.message}${cause}`;
}

/** Fails closed: an approver that throws has not approved anything. */
async function approve(approveUrl: ExecuteOptions['approveUrl'], url: string): Promise<ExecutionResult | undefined> {
  if (!approveUrl) return undefined;
  try {
    if (await approveUrl(new URL(url))) return undefined;
    return fail('url_rejected', `Destination not approved: ${url}`);
  } catch (error) {
    return fail('url_rejected', `Destination check failed for ${url}: ${describeError(error)}`);
  }
}

type BodyResult = { ok: true; body: string; bytes: number } | { ok: false; result: ExecutionResult };

/**
 * Reads the body as a stream and stops the moment it crosses the cap, so an endless or huge
 * answer costs at most `max` bytes of memory. `content-length` is only an early exit: it
 * counts compressed bytes, while the cap counts what the runtime hands us.
 */
async function readBody(response: Response, max: number): Promise<BodyResult> {
  const tooLarge = (): BodyResult => ({
    ok: false,
    result: fail('too_large', `Response exceeded ${max} bytes`),
  });

  const declared = Number(response.headers.get('content-length') ?? Number.NaN);
  if (declared > max) {
    void response.body?.cancel().catch(() => {});
    return tooLarge();
  }
  if (!response.body) return { ok: true, body: '', bytes: 0 };

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > max) {
      // Not awaited: the answer is already decided and a stalled server must not hold it up.
      void reader.cancel().catch(() => {});
      return tooLarge();
    }
    chunks.push(value);
  }

  const joined = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, body: decoderFor(response.headers.get('content-type')).decode(joined), bytes };
}

/**
 * UTF-8 unless the response names another charset, such as `iso-8859-1`. An unknown label
 * falls back to UTF-8 rather than failing a response that was otherwise fine.
 */
function decoderFor(contentType: string | null): TextDecoder {
  const charset = /charset="?([^";\s]+)"?/i.exec(contentType ?? '')?.[1];
  try {
    return new TextDecoder(charset ?? 'utf-8');
  } catch {
    return new TextDecoder('utf-8');
  }
}

/**
 * Renders the request, sends it and reads the answer, within a time and a size limit.
 * Never throws for an expected failure: invalid arguments, a rejected destination, a
 * timeout or a network error all come back as `{ ok: false, error }`.
 *
 * Redirects are followed by hand so every hop goes through `approveUrl`; with automatic
 * following, a `302` to an internal address would skip the check. Caller headers, which
 * carry the credentials, are dropped for good once a redirect leaves the original origin.
 *
 * Meant for servers (Node, Bun, Deno, edge). A browser hides manual redirects behind an
 * opaque response, so there a redirect is reported as an error instead of followed.
 */
export async function executeHttpTool(tool: HttpTool, args: unknown, options: ExecuteOptions = {}): Promise<ExecutionResult> {
  const started = performance.now();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;

  const rendered = renderRequest(tool, args);
  if (!rendered.ok) {
    return fail('invalid_arguments', 'The arguments do not match the tool input schema', { issues: rendered.errors });
  }

  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  const callerHeaders = lowerCaseKeys(options.headers ?? {});

  let { method, url } = rendered.value;
  let body = rendered.value.body;
  let configHeaders = rendered.value.headers;
  let sendCallerHeaders = true;

  try {
    for (let hop = 0; ; hop += 1) {
      const rejected = await approve(options.approveUrl, url);
      if (rejected) return rejected;
      signal.throwIfAborted();

      const headers = sendCallerHeaders ? { ...configHeaders, ...callerHeaders } : configHeaders;
      const init: RequestInit = { method, headers, signal, redirect: 'manual' };
      if (body !== undefined) init.body = body;
      const response = await fetch(url, init);

      if (response.type === 'opaqueredirect') {
        return fail('network', 'This runtime hides redirects, so they cannot be checked and followed');
      }

      const location = response.headers.get('location');
      if (REDIRECT_STATUSES.has(response.status) && location !== null) {
        void response.body?.cancel().catch(() => {});
        if (hop === MAX_REDIRECTS) return fail('too_many_redirects', `More than ${MAX_REDIRECTS} redirects`);

        let next: URL;
        try {
          next = new URL(location, url);
        } catch {
          return fail('network', `Invalid redirect location: ${location}`);
        }
        if (next.protocol !== 'http:' && next.protocol !== 'https:') {
          return fail('url_rejected', `Redirect to an unsupported scheme: ${next.href}`);
        }

        if (next.origin !== new URL(url).origin) sendCallerHeaders = false;
        const nextMethod = methodAfterRedirect(response.status, method);
        if (nextMethod !== method) {
          // The body is gone, and so are the headers that described it.
          body = undefined;
          const { 'content-type': _dropped, ...rest } = configHeaders;
          configHeaders = rest;
        }
        method = nextMethod;
        url = next.href;
        continue;
      }

      const read = await readBody(response, maxBytes);
      if (!read.ok) return read.result;

      const responseHeaders: Record<string, string> = {};
      response.headers.forEach((value, name) => {
        responseHeaders[name] = value;
      });

      const result: HttpToolResponse = {
        status: response.status,
        headers: responseHeaders,
        body: read.body,
        bytes: read.bytes,
        durationMs: Math.round(performance.now() - started),
        url,
      };
      return { ok: true, response: result };
    }
  } catch (error) {
    // Which signal fired says what happened; the error text differs in every runtime.
    if (options.signal?.aborted) return fail('aborted', 'The request was cancelled');
    if (timeout.aborted) return fail('timeout', `No complete response after ${timeoutMs} ms`);
    return fail('network', describeError(error));
  }
}
