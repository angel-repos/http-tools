import type { HttpMethod } from './definition/config.js';
import type { HttpTool } from './definition/parse.js';
import type { HttpToolIssue } from './issues.js';
import { renderRequest } from './render.js';

export interface ExecuteOptions {
  /** The whole exchange: every redirect and the full body. Default 30 s. */
  timeoutMs?: number;
  /** Counted after decompression. Default 10 MiB. */
  maxResponseBytes?: number;
  /** Ready-made headers, such as decrypted auth. They win over the config's. */
  headers?: Record<string, string>;
  /** Called before connecting to the first URL and to every redirect. `false` or a throw stops the request. */
  approveUrl?: (url: URL) => boolean | Promise<boolean>;
  signal?: AbortSignal;
}

/** What the API answered. A 4xx or 5xx is still a response: the call itself worked. */
export interface HttpToolResponse {
  status: number;
  /** Lower-case names. */
  headers: Record<string, string>;
  /** Decoded with the charset of `content-type`, UTF-8 by default. */
  body: string;
  /** After decompression. */
  bytes: number;
  durationMs: number;
  /** After redirects. */
  url: string;
}

export type ExecutionErrorCode =
  | 'invalid_arguments'
  | 'url_rejected'
  | 'timeout'
  | 'aborted'
  | 'too_large'
  | 'too_many_redirects'
  | 'network';

export interface ExecutionError {
  code: ExecutionErrorCode;
  /** For logs. It can name internal addresses, so it is not meant for the AI. */
  message: string;
  /** Only with `invalid_arguments`. */
  issues?: HttpToolIssue[];
}

export type ExecutionResult = { ok: true; response: HttpToolResponse } | { ok: false; error: ExecutionError };

/** The default of `mcp.mcp_servers.timeout_ms`. */
export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
export const MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const failure = (code: ExecutionErrorCode, message: string): ExecutionResult => ({ ok: false, error: { code, message } });

/** One request in a chain of redirects. */
interface Hop {
  method: HttpMethod;
  url: string;
  headers: Record<string, string>;
  body: string | undefined;
  /** Turned off for good once a redirect leaves the original origin: they carry the credentials. */
  withCallerHeaders: boolean;
}

/** The request a redirect leads to, following the same method rules as `fetch`. */
function followRedirect(hop: Hop, status: number, location: string): Hop | ExecutionResult {
  let next: URL;
  try {
    next = new URL(location, hop.url);
  } catch {
    return failure('network', `Invalid redirect location: ${location}`);
  }
  if (next.protocol !== 'http:' && next.protocol !== 'https:') {
    return failure('url_rejected', `Redirect to an unsupported scheme: ${next.href}`);
  }

  const toGet = (status === 303 && hop.method !== 'GET') || ((status === 301 || status === 302) && hop.method === 'POST');
  // Without a body, the header that described it goes too.
  const { 'content-type': _contentType, ...headersWithoutBody } = hop.headers;
  return {
    method: toGet ? 'GET' : hop.method,
    url: next.href,
    headers: toGet ? headersWithoutBody : hop.headers,
    body: toGet ? undefined : hop.body,
    withCallerHeaders: hop.withCallerHeaders && next.origin === new URL(hop.url).origin,
  };
}

/** Fails closed: an approver that throws has not approved anything. */
async function checkDestination(approveUrl: ExecuteOptions['approveUrl'], url: string): Promise<ExecutionResult | undefined> {
  if (!approveUrl) return undefined;
  try {
    return (await approveUrl(new URL(url))) ? undefined : failure('url_rejected', `Destination not approved: ${url}`);
  } catch (error) {
    return failure('url_rejected', `Destination check failed for ${url}: ${describeError(error)}`);
  }
}

/** Node puts the useful part (`ECONNREFUSED`) in `cause`. */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? `${error.message}: ${error.cause.message}` : error.message;
}

/** UTF-8 unless the response names another charset; an unknown one falls back to UTF-8. */
function decoderFor(contentType: string | null): TextDecoder {
  const charset = /charset="?([^";\s]+)"?/i.exec(contentType ?? '')?.[1];
  try {
    return new TextDecoder(charset ?? 'utf-8');
  } catch {
    return new TextDecoder('utf-8');
  }
}

/**
 * Reads the body as a stream and stops as soon as it crosses `max`, so a huge or endless
 * answer never costs more than that. `content-length` counts compressed bytes, so it only
 * allows an early exit.
 */
async function readBody(response: Response, max: number): Promise<{ text: string; bytes: number } | undefined> {
  if (Number(response.headers.get('content-length')) > max) {
    void response.body?.cancel().catch(() => {});
    return undefined;
  }
  if (!response.body) return { text: '', bytes: 0 };

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > max) {
      void reader.cancel().catch(() => {}); // Not awaited: a stalled server must not hold the answer up.
      return undefined;
    }
    chunks.push(value);
  }

  const joined = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: decoderFor(response.headers.get('content-type')).decode(joined), bytes };
}

/**
 * Renders the request, sends it and reads the answer, within a time and a size limit.
 * Expected failures come back as `{ ok: false, error }`; it never throws for them.
 *
 * Redirects are followed by hand, so every hop goes through `approveUrl`. Meant for servers:
 * a browser hides manual redirects, and there a redirect is reported instead of followed.
 */
export async function executeHttpTool(tool: HttpTool, args: unknown, options: ExecuteOptions = {}): Promise<ExecutionResult> {
  const started = performance.now();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;

  const rendered = renderRequest(tool, args);
  if (!rendered.ok) {
    return {
      ok: false,
      error: { code: 'invalid_arguments', message: 'The arguments do not match the tool input schema', issues: rendered.errors },
    };
  }

  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  const callerHeaders = Object.fromEntries(Object.entries(options.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  let hop: Hop = { ...rendered.value, body: rendered.value.body, withCallerHeaders: true };

  try {
    for (let redirects = 0; ; redirects += 1) {
      const rejected = await checkDestination(options.approveUrl, hop.url);
      if (rejected) return rejected;
      signal.throwIfAborted();

      const init: RequestInit = {
        method: hop.method,
        headers: hop.withCallerHeaders ? { ...hop.headers, ...callerHeaders } : hop.headers,
        signal,
        redirect: 'manual',
      };
      if (hop.body !== undefined) init.body = hop.body;
      const response = await fetch(hop.url, init);

      if (response.type === 'opaqueredirect') {
        return failure('network', 'This runtime hides redirects, so they cannot be checked and followed');
      }

      const location = response.headers.get('location');
      if (REDIRECT_STATUSES.has(response.status) && location !== null) {
        void response.body?.cancel().catch(() => {});
        if (redirects === MAX_REDIRECTS) return failure('too_many_redirects', `More than ${MAX_REDIRECTS} redirects`);
        const next = followRedirect(hop, response.status, location);
        if ('ok' in next) return next;
        hop = next;
        continue;
      }

      const body = await readBody(response, maxBytes);
      if (!body) return failure('too_large', `Response exceeded ${maxBytes} bytes`);
      return {
        ok: true,
        response: {
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: body.text,
          bytes: body.bytes,
          durationMs: Math.round(performance.now() - started),
          url: hop.url,
        },
      };
    }
  } catch (error) {
    // Which signal fired says what happened; the error text differs in every runtime.
    if (options.signal?.aborted) return failure('aborted', 'The request was cancelled');
    if (timeout.aborted) return failure('timeout', `No complete response after ${timeoutMs} ms`);
    return failure('network', describeError(error));
  }
}
