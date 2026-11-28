import { malformedPlaceholderMessage, parseTemplate } from '../template/placeholder.js';

export type UrlResult = { ok: true; value: string } | { ok: false; code: string; message: string };

const fail = (code: string, message: string): UrlResult => ({ ok: false, code, message });

/** `scheme://authority` followed by everything else. The authority ends at the first `/`. */
const URL_PARTS = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/]*)(.*)$/s;

/** RFC 3986 `pchar` plus `/`: what may appear unencoded in a path. */
const PATH_SAFE = /^[A-Za-z0-9\-._~!$&'()*+,;=:@/]$/;
const PERCENT_ESCAPE = /^[0-9A-Fa-f]{2}$/;

/** `.` and `..` in every spelling the platform `URL` treats as a dot segment. */
const DOT_SEGMENTS = new Set(['.', '..', '%2e', '.%2e', '%2e.', '%2e%2e']);

export function isDotSegment(segment: string): boolean {
  return DOT_SEGMENTS.has(segment.toLowerCase());
}

/**
 * Percent-encodes what is not allowed raw in a path and upper-cases existing escapes, so
 * `/a b/%c3%B1` and `/a%20b/%C3%B1` are stored identically. Done by hand rather than with
 * `URL` because `URL` would also encode the braces of every placeholder.
 */
function encodePathText(text: string): UrlResult {
  let out = '';
  for (let index = 0; index < text.length; ) {
    const char = text[index] as string;

    if (char === '%') {
      const hex = text.slice(index + 1, index + 3);
      if (!PERCENT_ESCAPE.test(hex)) {
        return fail('url.invalid', `Invalid percent-encoding "%${hex}" in the URL path`);
      }
      out += `%${hex.toUpperCase()}`;
      index += 3;
      continue;
    }

    if (PATH_SAFE.test(char)) {
      out += char;
      index += 1;
      continue;
    }

    const codePoint = String.fromCodePoint(text.codePointAt(index) as number);
    try {
      out += encodeURIComponent(codePoint);
    } catch {
      // A lone surrogate: not valid text, so it has no UTF-8 encoding.
      return fail('url.invalid', 'The URL path contains invalid characters');
    }
    index += codePoint.length;
  }
  return { ok: true, value: out };
}

/**
 * Validates the config URL and returns its canonical form. Placeholders may only appear in
 * the path: the origin is checked and normalized by the platform `URL` with no placeholder
 * in it, so nothing an argument contains can ever change the destination.
 */
export function canonicalizeUrl(raw: string): UrlResult {
  if (raw.includes('?')) return fail('url.has_query', 'The URL cannot contain "?": put query parameters in "query"');
  if (raw.includes('#')) return fail('url.has_fragment', 'The URL cannot contain a fragment ("#")');

  const parts = URL_PARTS.exec(raw);
  if (!parts) return fail('url.invalid', 'Expected an absolute URL such as https://api.example.com/v1/items');
  const [, scheme = '', authority = '', rest = ''] = parts;

  if (`${scheme}${authority}`.includes('{{')) {
    return fail('url.placeholder_in_origin', 'Placeholders are not allowed in the scheme, host or port');
  }

  let origin: URL;
  try {
    origin = new URL(`${scheme}://${authority}`);
  } catch {
    return fail('url.invalid', 'Expected an absolute URL such as https://api.example.com/v1/items');
  }

  if (origin.protocol !== 'http:' && origin.protocol !== 'https:') {
    return fail('url.invalid', `Only http and https are supported, not "${scheme}"`);
  }
  if (origin.username !== '' || origin.password !== '') {
    return fail('url.has_credentials', 'The URL cannot contain credentials: pass them as headers');
  }
  // Anything the parser moved out of the authority, such as `https://a.com\evil` read as
  // host `a.com` plus path `/evil`, would otherwise be dropped without a word.
  if (origin.pathname !== '/') {
    return fail('url.invalid', 'Expected an absolute URL such as https://api.example.com/v1/items');
  }

  const template = parseTemplate(rest === '' ? '/' : rest);
  if (!template.ok) {
    return fail('placeholder.malformed', malformedPlaceholderMessage(rest, template.index));
  }

  let path = '';
  for (const segment of template.segments) {
    if (segment.type === 'placeholder') {
      path += `{{${segment.name}}}`;
      continue;
    }
    const encoded = encodePathText(segment.value);
    if (!encoded.ok) return encoded;
    path += encoded.value;
  }

  // The platform `URL` collapses these when the request is sent, walking up the path.
  if (path.split('/').some(isDotSegment)) {
    return fail('url.dot_segment', 'The URL path cannot contain "." or ".." segments');
  }

  return { ok: true, value: `${origin.origin}${path}` };
}
