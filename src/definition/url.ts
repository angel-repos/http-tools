import { failed, type Checked } from '../issues.js';
import { parseTemplate } from '../placeholders.js';

/** `scheme://authority` and the rest. The authority ends at the first `/`. */
const URL_PARTS = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/]*)(.*)$/s;

/** A valid `%XX` escape, or any character outside RFC 3986 `pchar`, `/` and `%`. */
const TO_ENCODE = /%([0-9A-Fa-f]{2})|[^A-Za-z0-9\-._~!$&'()*+,;=:@/%]/gu;

const DOT_SEGMENTS = new Set(['.', '..', '%2e', '.%2e', '%2e.', '%2e%2e']);

/** `.` and `..` in every spelling the platform `URL` collapses, walking up the path. */
export const isDotSegment = (segment: string): boolean => DOT_SEGMENTS.has(segment.toLowerCase());

const EXAMPLE = 'Expected an absolute URL such as https://api.example.com/v1/items';

/**
 * Encodes what cannot appear raw in a path and upper-cases existing escapes, so `/a b` and
 * `/a%20b` are stored the same. Not done with `URL`, which would also encode `{{` and `}}`.
 */
function encodePathText(text: string): Checked<string> {
  let encoded: string;
  try {
    encoded = text.replace(TO_ENCODE, (match, hex?: string) => (hex ? `%${hex.toUpperCase()}` : encodeURIComponent(match)));
  } catch {
    return failed([], 'url.invalid', 'The URL path contains invalid characters'); // A lone surrogate.
  }
  if (/%(?![0-9A-F]{2})/.test(encoded)) return failed([], 'url.invalid', 'The URL path has a "%" that is not a valid escape');
  return { ok: true, value: encoded };
}

/**
 * Validates the config URL and returns its canonical form. The origin is parsed with no
 * placeholder in it, so no argument can ever change where the request goes.
 */
export function canonicalizeUrl(raw: string): Checked<string> {
  if (raw.includes('?')) return failed([], 'url.has_query', 'The URL cannot contain "?": put query parameters in "query"');
  if (raw.includes('#')) return failed([], 'url.has_fragment', 'The URL cannot contain a fragment ("#")');

  const [, scheme = '', authority = '', rest = ''] = URL_PARTS.exec(raw) ?? [];
  if (scheme === '') return failed([], 'url.invalid', EXAMPLE);
  if (`${scheme}${authority}`.includes('{{')) {
    return failed([], 'url.placeholder_in_origin', 'Placeholders are not allowed in the scheme, host or port');
  }

  let origin: URL;
  try {
    origin = new URL(`${scheme}://${authority}`);
  } catch {
    return failed([], 'url.invalid', EXAMPLE);
  }
  if (origin.protocol !== 'http:' && origin.protocol !== 'https:') {
    return failed([], 'url.invalid', `Only http and https are supported, not "${scheme}"`);
  }
  if (origin.username !== '' || origin.password !== '') {
    return failed([], 'url.has_credentials', 'The URL cannot contain credentials: pass them as headers');
  }
  // `https://a.com\evil` parses as host `a.com` plus path `/evil`; that path would be lost.
  if (origin.pathname !== '/') return failed([], 'url.invalid', EXAMPLE);

  const template = parseTemplate(rest || '/');
  if (!template.ok) return template;

  let path = '';
  for (const segment of template.value) {
    if (segment.type === 'placeholder') {
      path += `{{${segment.name}}}`;
      continue;
    }
    const encoded = encodePathText(segment.value);
    if (!encoded.ok) return encoded;
    path += encoded.value;
  }

  if (path.split('/').some(isDotSegment)) {
    return failed([], 'url.dot_segment', 'The URL path cannot contain "." or ".." segments');
  }
  return { ok: true, value: `${origin.origin}${path}` };
}
