import type { ExecutionErrorCode, ExecutionResult, HttpToolResponse } from './execute.js';

// The only file that knows MCP. Everything here is what the model reads: failures come back
// as `isError: true` so it can correct its call, and nothing about the network behind the
// API reaches it. The detailed `ExecutionError` stays with the caller, for its logs.

/** The MCP types this adapter produces, declared here to avoid depending on the SDK. */
export interface TextContent {
  type: 'text';
  text: string;
}

export interface CallToolResult {
  content: TextContent[];
  isError: boolean;
}

/** Fits any JSON error an API returns; stops a 200 KB HTML error page from flooding the context. */
export const ERROR_BODY_MAX_CHARS = 2_000;

const FAILURE_TEXT: Record<Exclude<ExecutionErrorCode, 'invalid_arguments'>, string> = {
  url_rejected: 'The destination is not allowed.',
  timeout: 'The API did not respond in time.',
  aborted: 'The call was cancelled.',
  too_large: 'The API response was too large.',
  too_many_redirects: 'The API redirected too many times.',
  network: 'The API could not be reached.',
};

const REASONS: Readonly<Record<number, string>> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  409: 'Conflict',
  410: 'Gone',
  413: 'Content Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Content',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  501: 'Not Implemented',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

const TEXT_TYPES = new Set([
  'application/json',
  'application/xml',
  'application/javascript',
  'application/x-www-form-urlencoded',
  'application/yaml',
  'application/x-yaml',
  'application/x-ndjson',
]);

/** A missing `content-type` counts as text: many APIs forget it, and what they send is JSON. */
function isText(contentType = ''): boolean {
  const media = (contentType.split(';')[0] ?? '').trim().toLowerCase();
  return media === '' || media.startsWith('text/') || TEXT_TYPES.has(media) || media.endsWith('+json') || media.endsWith('+xml');
}

/** By characters, so an emoji at the edge is never split. */
function truncate(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max).join('')}…[truncated]`;
}

const statusLine = (status: number) => (REASONS[status] ? `HTTP ${status} ${REASONS[status]}` : `HTTP ${status}`);

const result = (text: string, isError: boolean): CallToolResult => ({ content: [{ type: 'text', text }], isError });

function fromResponse({ status, headers, body, bytes }: HttpToolResponse): CallToolResult {
  const isError = status >= 400;
  const contentType = headers['content-type'];

  if (!isText(contentType)) {
    const note = `The API returned binary content (${contentType}, ${Math.ceil(bytes / 1024)} KB), which this tool cannot pass on.`;
    return result(isError ? `${statusLine(status)}\n${note}` : note, true);
  }
  if (!isError) return result(body === '' ? `Request succeeded with status ${status} and no content.` : body, false);
  return result(body === '' ? statusLine(status) : `${statusLine(status)}\n${truncate(body, ERROR_BODY_MAX_CHARS)}`, true);
}

/**
 * Maps an execution to an MCP `CallToolResult`: the body for 2xx and 3xx; status and a
 * shortened body for 4xx and 5xx; an error for binary content; every issue for invalid
 * arguments; and a fixed sentence for any other failure.
 */
export function toCallToolResult(execution: ExecutionResult): CallToolResult {
  if (execution.ok) return fromResponse(execution.response);

  const { error } = execution;
  if (error.code === 'invalid_arguments') {
    const lines = (error.issues ?? []).map((found) => `- ${found.field}: ${found.message}`);
    return result(['Invalid arguments:', ...lines].join('\n'), true);
  }
  return result(FAILURE_TEXT[error.code], true);
}
