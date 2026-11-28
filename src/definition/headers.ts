/** RFC 9110 `token`. */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/** Visible ASCII, space and tab. Without CR and LF a value cannot start another header. */
const HEADER_VALUE = /^[\t\x20-\x7E]*$/;

/** The connection and the framing belong to the HTTP client; a config that sets them can misroute the request. */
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

export const isValidHeaderName = (name: string): boolean => HEADER_NAME.test(name);

export const isValidHeaderValue = (value: string): boolean => HEADER_VALUE.test(value);

export const isForbiddenHeader = (name: string): boolean => FORBIDDEN.has(name) || name.startsWith('proxy-');
