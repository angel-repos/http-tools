/** RFC 9110 `token`: the characters allowed in a header name. */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/** Visible ASCII, space and tab. No CR or LF, so a value can never start a new header. */
const HEADER_VALUE = /^[\t\x20-\x7E]*$/;

/**
 * Headers that describe the connection or the framing rather than the request. The runtime
 * owns them; letting a config set `content-length` or `host` is a way to desync or
 * misroute the request.
 */
export const FORBIDDEN_HEADERS = [
  'connection',
  'content-length',
  'host',
  'keep-alive',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
] as const;

const FORBIDDEN = new Set<string>(FORBIDDEN_HEADERS);

export function isValidHeaderName(name: string): boolean {
  return HEADER_NAME.test(name);
}

export function isForbiddenHeader(name: string): boolean {
  return FORBIDDEN.has(name) || name.startsWith('proxy-');
}

/**
 * Checks the literal text around placeholders. Rendered argument values are checked again
 * when the request is built, since they only exist then.
 */
export function isValidHeaderValue(value: string): boolean {
  return HEADER_VALUE.test(value);
}
