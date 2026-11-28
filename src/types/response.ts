import type { HttpToolIssue } from './issue.js';

/** What the remote API answered. A 4xx or 5xx is still a response: the call itself worked. */
export interface HttpToolResponse {
  status: number;
  /** Lower-case names. */
  headers: Record<string, string>;
  /** Decoded with the charset of `content-type`, UTF-8 by default. */
  body: string;
  /** Bytes read after decompression, which is what the cap is measured against. */
  bytes: number;
  durationMs: number;
  /** The final URL, after redirects. */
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
  message: string;
  /** Only for `invalid_arguments`: the same issues `renderRequest` returns. */
  issues?: HttpToolIssue[];
}

export type ExecutionResult = { ok: true; response: HttpToolResponse } | { ok: false; error: ExecutionError };

export interface ExecuteOptions {
  /** Covers the whole exchange: every redirect and the full body read. */
  timeoutMs?: number;
  /** Counted after decompression, so a small gzip cannot expand into a huge body. */
  maxResponseBytes?: number;
  /** Ready-made headers from the caller, such as decrypted auth. They win over the config's. */
  headers?: Record<string, string>;
  /**
   * Called with the first URL and with every redirect target before connecting. Returning
   * `false`, or throwing, stops the request.
   */
  approveUrl?: (url: URL) => boolean | Promise<boolean>;
  /** Cancels everything from outside, e.g. when the MCP client cancels the call. */
  signal?: AbortSignal;
}
