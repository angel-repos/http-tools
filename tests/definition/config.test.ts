import { describe, expect, it } from 'vitest';

import { httpToolJsonSchema } from '@axium-lab/http-tools';

import { codes, ok } from '../helpers.js';

describe('config — canonical output', () => {
  it('fills query and headers and leaves body absent', () => {
    expect(ok({})).toEqual({
      method: 'GET',
      url: 'https://api.example.com/v1/items',
      query: {},
      headers: {},
    });
  });

  it('emits keys in a stable order whatever the input order', () => {
    const config = ok({
      body: { value: { a: 1 }, type: 'json' },
      headers: {},
      method: 'POST',
      query: {},
    });
    expect(Object.keys(config)).toEqual(['method', 'url', 'query', 'headers', 'body']);
    expect(Object.keys(config.body ?? {})).toEqual(['type', 'value']);
  });

  it('accepts a full Jira-style config with fixed values and placeholders', () => {
    const config = ok({
      method: 'POST',
      url: 'https://acme.atlassian.net/rest/api/3/issue',
      headers: { Accept: 'application/json' },
      body: {
        type: 'json',
        value: {
          fields: {
            project: { key: 'OPS' },
            summary: '{{summary}}',
            priority: { name: '{{priority}}' },
            labels: ['axium', 'ai-generated'],
            notify: false,
            weight: 3,
            parent: null,
          },
        },
      },
    });
    expect(config.headers).toEqual({ accept: 'application/json' });
    expect(config.body?.value).toMatchObject({ fields: { summary: '{{summary}}', weight: 3 } });
  });
});

describe('config — root', () => {
  it('requires method and url', () => {
    expect(codes({ method: undefined, url: undefined })).toEqual(['method:invalid_value', 'url:invalid_type']);
  });

  it('rejects unknown keys, so a typo is not ignored', () => {
    expect(codes({ heders: {} })).toEqual(['(root):unrecognized_keys']);
  });
});

describe('config — method', () => {
  it('accepts every supported method', () => {
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'QUERY']) expect(ok({ method }).method).toBe(method);
  });

  it('is case-sensitive: the console offers a fixed list', () => {
    expect(codes({ method: 'post' })).toEqual(['method:invalid_value']);
  });

  it('rejects methods a tool has no use for', () => {
    expect(codes({ method: 'HEAD' })).toEqual(['method:invalid_value']);
  });
});

describe('config — url', () => {
  it('stores the canonical form', () => {
    expect(ok({ url: 'HTTPS://API.example.com:443/v1/{{id}}' }).url).toBe('https://api.example.com/v1/{{id}}');
  });

  it('reports url rules under the url field', () => {
    expect(codes({ url: 'https://{{tenant}}.example.com/' })).toEqual(['url:url.placeholder_in_origin']);
  });
});

describe('config — query', () => {
  it('keeps insertion order', () => {
    expect(Object.keys(ok({ query: { z: '1', a: '2', m: '{{m}}' } }).query)).toEqual(['z', 'a', 'm']);
  });

  it('rejects an empty name', () => {
    expect(codes({ query: { '': 'x' } })).toEqual(['query.:invalid_key']);
  });

  it('rejects a placeholder in a name', () => {
    expect(codes({ query: { '{{field}}': 'x' } })).toEqual(['query.{{field}}:placeholder.not_allowed']);
  });

  it('rejects a malformed placeholder in a value', () => {
    expect(codes({ query: { limit: '{{ limit }}' } })).toEqual(['query.limit:placeholder.malformed']);
  });

  it('only takes strings', () => {
    expect(codes({ query: { limit: 10 } })).toEqual(['query.limit:invalid_type']);
  });
});

describe('config — headers', () => {
  it('lower-cases names and trims values', () => {
    expect(ok({ headers: { 'X-Api-Version': '  2024-01  ', Accept: 'application/json' } }).headers).toEqual({
      'x-api-version': '2024-01',
      accept: 'application/json',
    });
  });

  it('allows placeholders in values', () => {
    expect(ok({ headers: { 'X-Tenant': 'acme-{{tenant}}' } }).headers).toEqual({ 'x-tenant': 'acme-{{tenant}}' });
  });

  it('rejects the same name in two spellings', () => {
    expect(codes({ headers: { Accept: 'a', accept: 'b' } })).toEqual(['headers.accept:header.duplicate']);
  });

  it('rejects headers the HTTP client owns', () => {
    expect(codes({ headers: { Host: 'evil.com', 'Content-Length': '1', 'Proxy-Authorization': 'x' } })).toEqual([
      'headers.Host:header.forbidden',
      'headers.Content-Length:header.forbidden',
      'headers.Proxy-Authorization:header.forbidden',
    ]);
  });

  it('rejects an invalid name', () => {
    expect(codes({ headers: { 'X Tenant': 'a' } })).toEqual(['headers.X Tenant:header.invalid_name']);
  });

  it('rejects a placeholder in a name', () => {
    expect(codes({ headers: { 'X-{{name}}': 'a' } })).toEqual(['headers.X-{{name}}:placeholder.not_allowed']);
  });

  it('rejects CR and LF, so a value cannot start a new header', () => {
    expect(codes({ headers: { 'X-A': 'a\r\nX-Injected: 1' } })).toEqual(['headers.X-A:header.invalid_value']);
  });

  it('rejects non-ASCII values', () => {
    expect(codes({ headers: { 'X-A': 'España' } })).toEqual(['headers.X-A:header.invalid_value']);
  });

  it('rejects a malformed placeholder in a value', () => {
    expect(codes({ headers: { Authorization: 'Bearer {{ token }}' } })).toEqual([
      'headers.Authorization:placeholder.malformed',
    ]);
  });
});

describe('config — body', () => {
  it('accepts any JSON value, placeholders included', () => {
    expect(ok({ method: 'POST', body: { type: 'json', value: '{{payload}}' } }).body).toEqual({
      type: 'json',
      value: '{{payload}}',
    });
  });

  it('is allowed on DELETE', () => {
    expect(ok({ method: 'DELETE', body: { type: 'json', value: { ids: [1] } } }).body?.value).toEqual({ ids: [1] });
  });

  it('is allowed on QUERY, which exists to carry one', () => {
    expect(ok({ method: 'QUERY', body: { type: 'json', value: { where: { status: '{{status}}' } } } }).body?.value).toEqual(
      { where: { status: '{{status}}' } },
    );
  });

  it('is not allowed on GET', () => {
    expect(codes({ body: { type: 'json', value: {} } })).toEqual(['body:body.not_allowed']);
  });

  it('rejects an unsupported type', () => {
    expect(codes({ method: 'POST', body: { type: 'xml', value: '<a/>' } })).toEqual(['body.type:invalid_value']);
  });

  it('rejects a placeholder in an object key', () => {
    expect(codes({ method: 'POST', body: { type: 'json', value: { fields: { '{{k}}': 1 } } } })).toEqual([
      'body.value.fields.{{k}}:placeholder.not_allowed',
    ]);
  });

  it('reports malformed placeholders at their exact path', () => {
    expect(
      codes({ method: 'POST', body: { type: 'json', value: { labels: ['ok', '{{ bad }}'] } } }),
    ).toEqual(['body.value.labels.1:placeholder.malformed']);
  });

  it('rejects values that are not JSON', () => {
    expect(codes({ method: 'POST', body: { type: 'json', value: { at: new Date(0) } } })).toEqual([
      'body.value:invalid_union',
    ]);
  });
});

describe('config — several errors at once', () => {
  it('reports every problem in a single pass', () => {
    expect(
      codes({
        url: 'https://x.com/a?b=1',
        query: { '{{k}}': 'v' },
        headers: { Host: 'x' },
      }),
    ).toEqual(['url:url.has_query', 'query.{{k}}:placeholder.not_allowed', 'headers.Host:header.forbidden']);
  });
});

describe('httpToolJsonSchema', () => {
  it('describes the input side for forms', () => {
    const schema = httpToolJsonSchema() as {
      required: string[];
      properties: Record<string, { enum?: string[]; default?: unknown }>;
      additionalProperties: boolean;
    };
    expect(schema.required).toEqual(['method', 'url']);
    expect(schema.properties.method?.enum).toEqual(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'QUERY']);
    expect(schema.properties.query?.default).toEqual({});
    expect(schema.additionalProperties).toBe(false);
  });
});
