import { describe, expect, it } from 'vitest';

import { canonicalizeUrl } from '../../src/definition/url.js';

const canonical = (raw: string) => {
  const result = canonicalizeUrl(raw);
  if (!result.ok) throw new Error(`expected valid: ${JSON.stringify(result.errors)}`);
  return result.value;
};

const code = (raw: string) => {
  const result = canonicalizeUrl(raw);
  if (result.ok) throw new Error(`expected invalid, got ${result.value}`);
  return result.errors[0]?.code;
};

describe('canonicalizeUrl — canonical form', () => {
  it('keeps an already canonical URL as is', () => {
    expect(canonical('https://api.example.com/v1/items')).toBe('https://api.example.com/v1/items');
  });

  it('lower-cases scheme and host', () => {
    expect(canonical('HTTPS://API.Example.COM/V1')).toBe('https://api.example.com/V1');
  });

  it('drops the default port and keeps any other', () => {
    expect(canonical('https://api.example.com:443/x')).toBe('https://api.example.com/x');
    expect(canonical('http://api.example.com:80/x')).toBe('http://api.example.com/x');
    expect(canonical('https://api.example.com:8443/x')).toBe('https://api.example.com:8443/x');
  });

  it('adds the root path when there is none', () => {
    expect(canonical('https://api.example.com')).toBe('https://api.example.com/');
  });

  it('converts an international host to punycode', () => {
    expect(canonical('https://ejemplo-ñ.es/x')).toBe('https://xn--ejemplo--k3a.es/x');
  });

  it('accepts IP addresses', () => {
    expect(canonical('http://10.0.0.1:8080/x')).toBe('http://10.0.0.1:8080/x');
    expect(canonical('http://[::1]/x')).toBe('http://[::1]/x');
  });

  it('percent-encodes what is not allowed raw in a path', () => {
    expect(canonical('https://x.com/a b/ñ')).toBe('https://x.com/a%20b/%C3%B1');
  });

  it('upper-cases existing escapes so both spellings store the same', () => {
    expect(canonical('https://x.com/%c3%b1')).toBe('https://x.com/%C3%B1');
  });

  it('keeps placeholders in the path untouched', () => {
    expect(canonical('https://x.com/users/{{user_id}}/files/{{name}}.json')).toBe(
      'https://x.com/users/{{user_id}}/files/{{name}}.json',
    );
  });

  it('encodes a lone brace in the path but not a placeholder next to it', () => {
    expect(canonical('https://x.com/{a}/{{b}}')).toBe('https://x.com/%7Ba%7D/{{b}}');
  });
});

describe('canonicalizeUrl — rejected', () => {
  it('a relative or schemeless URL', () => {
    expect(code('/v1/items')).toBe('url.invalid');
    expect(code('api.example.com/v1')).toBe('url.invalid');
  });

  it('a scheme other than http and https', () => {
    expect(code('ftp://files.example.com/x')).toBe('url.invalid');
    expect(code('file:///etc/passwd')).toBe('url.invalid');
  });

  it('an empty host', () => {
    expect(code('https:///x')).toBe('url.invalid');
  });

  it('a backslash that would silently move part of the host into the path', () => {
    expect(code('https://a.com\\evil/x')).toBe('url.invalid');
  });

  it('a placeholder in the host, port or scheme', () => {
    expect(code('https://{{tenant}}.atlassian.net/x')).toBe('url.placeholder_in_origin');
    expect(code('https://api.example.com:{{port}}/x')).toBe('url.placeholder_in_origin');
    expect(code('{{scheme}}://api.example.com/x')).toBe('url.invalid');
  });

  it('credentials', () => {
    expect(code('https://user:pass@api.example.com/x')).toBe('url.has_credentials');
  });

  it('a query string', () => {
    expect(code('https://x.com/items?limit=10')).toBe('url.has_query');
  });

  it('a fragment', () => {
    expect(code('https://x.com/items#top')).toBe('url.has_fragment');
  });

  it('dot segments in any spelling', () => {
    expect(code('https://x.com/a/../admin')).toBe('url.dot_segment');
    expect(code('https://x.com/a/./b')).toBe('url.dot_segment');
    expect(code('https://x.com/a/%2E%2e/admin')).toBe('url.dot_segment');
  });

  it('a broken percent-escape', () => {
    expect(code('https://x.com/100%')).toBe('url.invalid');
    expect(code('https://x.com/%zz')).toBe('url.invalid');
  });

  it('a malformed placeholder in the path', () => {
    expect(code('https://x.com/users/{{ id }}')).toBe('placeholder.malformed');
  });
});
