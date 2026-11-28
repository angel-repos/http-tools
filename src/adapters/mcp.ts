/**
 * The only file that knows MCP exists. It turns an execution into the `CallToolResult` a
 * `tools/call` answers with, and nothing in the core imports it: another consumer, such as
 * the agents module, can map the same execution to its own shape.
 *
 * Everything here is what the model reads, so two rules apply. Failures come back as
 * `isError: true` inside the result, never as protocol errors, so the model can see them and
 * correct its call. And nothing about the network behind the API reaches it: internal
 * addresses and runtime error text stay in the `ExecutionResult`, which the caller logs.
 */
import type { HttpToolResponse, ExecutionErrorCode, ExecutionResult } from '../types/response.js';

/** The subset of MCP content this adapter produces. Declared here to avoid depending on the SDK. */
export interface TextContent {
  type: 'text';
  text: string;
}

export interface CallToolResult {
  content: TextContent[];
  isError: boolean;
}

/**
 * Enough for any JSON error an API sends back, short enough that a 200 KB HTML error page
 * from a proxy does not flood the model's context.
 */
export const ERROR_BODY_MAX_CHARS = 2_000;

/** Fixed text per failure. The detailed message stays with the caller, out of the model's reach. */
const FAILURE_TEXT: Record<Exclude<ExecutionErrorCode, 'invalid_arguments'>, string> = {
  url_rejected: 'The destination is not allowed.',
  timeout: 'The API did not respond in time.',
  aborted: 'The call was cancelled.',
  too_large: 'The API response was too large.',
  too_many_redirects: 'The API redirected too many times.',
  network: 'The API could not be reached.',
};

/** Reason phrases for the statuses an API commonly answers with; others show the number alone. */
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

const TEXTUAL_TYPES = new Set([
  'application/json',
  'application/xml',
  'application/javascript',
  'application/x-www-form-urlencoded',
  'application/yaml',
  'application/x-yaml',
  'application/x-ndjson',
]);

/**
 * Whether the body is text the model can read. A missing `content-type` counts as text:
 * plenty of APIs forget it, and what they send is almost always JSON.
 */
function isTextual(contentType: string | undefined): boolean {
  const media = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  return (
    media === '' ||
    media.startsWith('text/') ||
    TEXTUAL_TYPES.has(media) ||
    media.endsWith('+json') ||
    media.endsWith('+xml')
  );
}

/** Cuts by characters, not UTF-16 units, so an emoji at the edge is never split in half. */
function truncate(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max).join('')}…[truncated]`;
}

const result = (text: string, isError: boolean): CallToolResult => ({ content: [{ type: 'text', text }], isError });

function fromResponse(response: HttpToolResponse): CallToolResult {
  const isError = response.status >= 400;
  const contentType = response.headers['content-type'];

  if (!isTextual(contentType)) {
    const size = `${Math.ceil(response.bytes / 1024)} KB`;
    const note = `The API returned binary content (${contentType}, ${size}), which this tool cannot pass on.`;
    return result(isError ? `${statusLine(response.status)}\n${note}` : note, true);
  }

  if (!isError) {
    if (response.body === '') return result(`Request succeeded with status ${response.status} and no content.`, false);
    return result(response.body, false);
  }

  const body = truncate(response.body, ERROR_BODY_MAX_CHARS);
  return result(body === '' ? statusLine(response.status) : `${statusLine(response.status)}\n${body}`, true);
}

function statusLine(status: number): string {
  const reason = REASONS[status];
  return reason === undefined ? `HTTP ${status}` : `HTTP ${status} ${reason}`;
}

/**
 * Maps an execution to an MCP `CallToolResult`:
 *
 * - 2xx and 3xx: the body as sent, `isError: false`.
 * - 4xx and 5xx: `HTTP <status> <reason>` and the body cut to `ERROR_BODY_MAX_CHARS`, so the
 *   model can read why and try again.
 * - Binary content: an error that names the type; only text reaches the model.
 * - Invalid arguments: every issue with its field, which is what the model needs to fix the call.
 * - Any other failure: a fixed sentence per code.
 */
export function toCallToolResult(execution: ExecutionResult): CallToolResult {
  if (execution.ok) return fromResponse(execution.response);

  const { error } = execution;
  if (error.code === 'invalid_arguments') {
    const lines = (error.issues ?? []).map((issue) => `- ${issue.field}: ${issue.message}`);
    return result(['Invalid arguments:', ...lines].join('\n'), true);
  }
  return result(FAILURE_TEXT[error.code], true);
}
