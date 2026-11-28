import { describe, expect, it } from 'vitest';

import { assertHttpTool, HttpToolValidationError, parseHttpTool } from '@axium-lab/http-tools';

const jira = {
  inputSchema: {
    type: 'object',
    properties: {
      summary: { type: 'string', maxLength: 255 },
      description: { type: 'string' },
      priority: { type: 'string', enum: ['High', 'Medium', 'Low'], default: 'Medium' },
    },
    required: ['summary', 'description'],
    additionalProperties: false,
  },
  config: {
    method: 'POST',
    url: 'https://acme.atlassian.net/rest/api/3/issue',
    headers: { Accept: 'application/json' },
    body: {
      type: 'json',
      value: {
        fields: {
          project: { key: 'OPS' },
          issuetype: { name: 'Task' },
          summary: '{{summary}}',
          description: '{{description}}',
          priority: { name: '{{priority}}' },
          labels: ['axium', 'ai-generated'],
        },
      },
    },
  },
};

/** A tool whose inputSchema declares `properties` and whose config is GET `url` plus overrides. */
const tool = (properties: Record<string, unknown>, required: string[], config: Record<string, unknown>) => ({
  inputSchema: { type: 'object', properties, required },
  config: { method: 'GET', url: 'https://api.example.com/v1/items', ...config },
});

const codes = (input: unknown): string[] => {
  const result = parseHttpTool(input);
  if (result.ok) throw new Error('expected invalid');
  return result.errors.map((e) => `${e.field}:${e.code}`);
};

const warnings = (input: unknown): string[] => {
  const result = parseHttpTool(input);
  if (!result.ok) throw new Error(`expected valid: ${JSON.stringify(result.errors)}`);
  return result.warnings.map((w) => `${w.field}:${w.code}`);
};

const string = { type: 'string' };
const strings = { type: 'array', items: { type: 'string' } };

describe('parseHttpTool — valid', () => {
  it('accepts the Jira example and returns it canonical', () => {
    const result = parseHttpTool(jira);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.warnings).toEqual([]);
    expect(result.value.config.headers).toEqual({ accept: 'application/json' });
    expect(result.value.inputSchema.required).toEqual(['summary', 'description']);
  });

  it('accepts a tool without arguments', () => {
    expect(warnings(tool({}, [], {}))).toEqual([]);
  });
});

describe('parseHttpTool — root', () => {
  it('needs both halves and nothing else', () => {
    expect(codes({ config: jira.config })).toEqual(['inputSchema:input_schema.invalid_value']);
    expect(codes({ ...jira, extra: 1 })).toEqual(['(root):unrecognized_keys']);
  });

  it('reports inputSchema errors under the inputSchema field', () => {
    expect(codes(tool({ p: { type: 'object' } }, [], {}))).toEqual(['inputSchema.properties.p.type:input_schema.unsupported']);
  });

  it('reports errors of both halves together', () => {
    expect(codes(tool({ p: { $ref: '#/x' } }, [], { url: 'https://x.com/a?b' }))).toEqual([
      'inputSchema.properties.p.type:input_schema.unsupported',
      'config.url:url.has_query',
    ]);
  });

  it('skips the cross-check while a half is invalid, to avoid knock-on errors', () => {
    expect(codes(tool({ id: { type: 'object' } }, [], { url: 'https://x.com/{{id}}' }))).toEqual([
      'inputSchema.properties.id.type:input_schema.unsupported',
    ]);
  });
});

describe('parseHttpTool — placeholders against inputSchema', () => {
  it('rejects a placeholder that is not a property, at its exact path', () => {
    expect(codes(tool({ user_id: string }, ['user_id'], { url: 'https://x.com/users/{{usr_id}}' }))).toEqual([
      'config.url:placeholder.unknown',
    ]);
    expect(
      codes({ ...jira, config: { ...jira.config, body: { type: 'json', value: { fields: { summary: '{{sumary}}' } } } } }),
    ).toEqual(['config.body.value.fields.summary:placeholder.unknown']);
  });

  it('uses the stored, lower-cased header name in the path', () => {
    expect(codes(tool({}, [], { headers: { 'X-Tenant': '{{tenant}}' } }))).toEqual([
      'config.headers.x-tenant:placeholder.unknown',
    ]);
  });

  it('accepts an optional argument where it can be left out', () => {
    expect(
      warnings(
        tool({ limit: string, tenant: string, status: string }, [], {
          method: 'POST',
          query: { limit: '{{limit}}' },
          headers: { 'X-Tenant': '{{tenant}}' },
          body: { type: 'json', value: { filter: { status: '{{status}}' } } },
        }),
      ),
    ).toEqual([]);
  });

  it('rejects an optional argument in the path, inside text or inside an array', () => {
    expect(
      codes(
        tool({ id: string, token: string, tag: string, note: string }, [], {
          method: 'POST',
          url: 'https://x.com/items/{{id}}',
          headers: { Authorization: 'Bearer {{token}}' },
          body: { type: 'json', value: { tags: ['{{tag}}'], text: 'Note: {{note}}' } },
        }),
      ),
    ).toEqual([
      'config.url:placeholder.optional_not_omittable',
      'config.headers.authorization:placeholder.optional_not_omittable',
      'config.body.value.tags.0:placeholder.optional_not_omittable',
      'config.body.value.text:placeholder.optional_not_omittable',
    ]);
  });

  it('rejects an optional argument as the whole body', () => {
    expect(codes(tool({ payload: string }, [], { method: 'POST', body: { type: 'json', value: '{{payload}}' } }))).toEqual([
      'config.body.value:placeholder.optional_not_omittable',
    ]);
  });

  it('accepts an optional argument anywhere once it has a default', () => {
    expect(
      warnings(tool({ id: { type: 'string', default: 'me' } }, [], { url: 'https://x.com/users/{{id}}' })),
    ).toEqual([]);
  });

  it('accepts a required argument anywhere', () => {
    expect(
      warnings(tool({ id: string, token: string }, ['id', 'token'], {
        url: 'https://x.com/users/{{id}}',
        headers: { Authorization: 'Bearer {{token}}' },
      })),
    ).toEqual([]);
  });

  it('accepts an array as a whole query or body value', () => {
    expect(
      warnings(tool({ ids: strings, tags: strings }, ['ids', 'tags'], {
        method: 'POST',
        query: { ids: '{{ids}}' },
        body: { type: 'json', value: { tags: '{{tags}}' } },
      })),
    ).toEqual([]);
  });

  it('rejects an array where it has no rendering', () => {
    expect(
      codes(tool({ ids: strings }, ['ids'], {
        method: 'POST',
        url: 'https://x.com/items/{{ids}}',
        query: { q: 'id:{{ids}}' },
        headers: { 'X-Ids': '{{ids}}' },
        body: { type: 'json', value: { text: 'ids {{ids}}' } },
      })),
    ).toEqual([
      'config.url:placeholder.not_scalar',
      'config.query.q:placeholder.not_scalar',
      'config.headers.x-ids:placeholder.not_scalar',
      'config.body.value.text:placeholder.not_scalar',
    ]);
  });
});

describe('parseHttpTool — warnings', () => {
  it('warns about a property no placeholder uses', () => {
    expect(warnings(tool({ id: string, unused: string }, ['id'], { url: 'https://x.com/{{id}}' }))).toEqual([
      'inputSchema.properties.unused:placeholder.unused_property',
    ]);
  });

  it('warns about plain http', () => {
    expect(warnings(tool({}, [], { url: 'http://intranet.local/api' }))).toEqual(['config.url:url.insecure']);
  });
});

describe('assertHttpTool', () => {
  it('returns the canonical tool', () => {
    expect(assertHttpTool(jira).config.method).toBe('POST');
  });

  it('throws with every issue attached', () => {
    try {
      assertHttpTool(tool({}, [], { url: 'https://x.com/{{a}}/{{b}}' }));
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(HttpToolValidationError);
      expect((error as HttpToolValidationError).issues.map((i) => i.code)).toEqual([
        'placeholder.unknown',
        'placeholder.unknown',
      ]);
    }
  });
});
