import { describe, expect, it } from 'vitest';

import { assertHttpTool, renderRequest } from '@axium-lab/http-tools';

const string = { type: 'string' };

/** A parsed tool from properties, required names and a config (GET to api.example.com by default). */
const toolOf = (properties: Record<string, unknown>, required: string[], config: Record<string, unknown>) =>
  assertHttpTool({
    inputSchema: { type: 'object', properties, required },
    config: { method: 'GET', url: 'https://api.example.com/v1', ...config },
  });

const render = (tool: ReturnType<typeof toolOf>, args: unknown) => {
  const result = renderRequest(tool, args);
  if (!result.ok) throw new Error(`expected valid: ${JSON.stringify(result.errors)}`);
  return result.value;
};

const codes = (tool: ReturnType<typeof toolOf>, args: unknown): string[] => {
  const result = renderRequest(tool, args);
  if (result.ok) throw new Error(`expected invalid, got ${JSON.stringify(result.value)}`);
  return result.errors.map((e) => `${e.field}:${e.code}`);
};

describe('renderRequest — the Jira example', () => {
  const jira = toolOf(
    {
      summary: string,
      description: string,
      priority: { type: 'string', enum: ['High', 'Medium', 'Low'], default: 'Medium' },
      story_points: { type: 'number' },
    },
    ['summary', 'description'],
    {
      method: 'POST',
      url: 'https://acme.atlassian.net/rest/api/3/issue',
      headers: { Accept: 'application/json' },
      body: {
        type: 'json',
        value: {
          fields: {
            project: { key: 'OPS' },
            summary: '{{summary}}',
            description: '{{description}}',
            priority: { name: '{{priority}}' },
            story_points: '{{story_points}}',
            labels: ['axium', 'ai-generated'],
            notify: false,
          },
        },
      },
    },
  );

  it('keeps fixed values, fills placeholders and applies defaults', () => {
    expect(render(jira, { summary: 'DB down', description: 'pg timeout "eu-west"', story_points: 3 })).toEqual({
      method: 'POST',
      url: 'https://acme.atlassian.net/rest/api/3/issue',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({
        fields: {
          project: { key: 'OPS' },
          summary: 'DB down',
          description: 'pg timeout "eu-west"',
          priority: { name: 'Medium' },
          story_points: 3,
          labels: ['axium', 'ai-generated'],
          notify: false,
        },
      }),
    });
  });

  it('leaves out a body property whose optional argument was not sent', () => {
    const body = JSON.parse(render(jira, { summary: 's', description: 'd' }).body ?? '');
    expect('story_points' in body.fields).toBe(false);
  });

  it('validates the arguments before rendering anything', () => {
    expect(codes(jira, { summary: 's' })).toEqual(['description:arguments.required']);
  });
});

describe('renderRequest — url path', () => {
  const tool = toolOf({ id: string, file: string }, ['id', 'file'], {
    url: 'https://api.example.com/v1/orders/{{id}}/files/{{file}}.json',
  });

  it('encodes each value inside its own segment', () => {
    expect(render(tool, { id: 'A/77 #1?x', file: 'ñ' }).url).toBe(
      'https://api.example.com/v1/orders/A%2F77%20%231%3Fx/files/%C3%B1.json',
    );
  });

  it('renders numbers and booleans as text', () => {
    const numeric = toolOf({ n: { type: 'number' }, b: { type: 'boolean' } }, ['n', 'b'], {
      url: 'https://x.com/{{n}}/{{b}}',
    });
    expect(render(numeric, { n: 19.5, b: true }).url).toBe('https://x.com/19.5/true');
  });

  it('rejects values that would walk up the path or change the endpoint', () => {
    expect(codes(tool, { id: '..', file: 'x' })).toEqual(['id:arguments.unsafe_path_segment']);
    expect(codes(tool, { id: '.', file: 'x' })).toEqual(['id:arguments.unsafe_path_segment']);
    expect(codes(tool, { id: '', file: 'x' })).toEqual(['id:arguments.unsafe_path_segment']);
  });

  it('allows dots that are not a whole segment', () => {
    expect(render(tool, { id: '1.2', file: '..' }).url).toBe('https://api.example.com/v1/orders/1.2/files/...json');
  });

  it('catches a dot segment built from two arguments', () => {
    const pair = toolOf({ a: string, b: string }, ['a', 'b'], { url: 'https://x.com/v1/{{a}}{{b}}/admin' });
    expect(codes(pair, { a: '.', b: '.' })).toEqual(['a:arguments.unsafe_path_segment']);
  });

  it('never changes the host, whatever the value', () => {
    const host = toolOf({ id: string }, ['id'], { url: 'https://api.example.com/{{id}}' });
    expect(render(host, { id: '@evil.com' }).url).toBe('https://api.example.com/%40evil.com');
    expect(render(host, { id: '/evil.com' }).url).toBe('https://api.example.com/%2Fevil.com');
    expect(new URL(render(host, { id: '\\\\evil.com' }).url).host).toBe('api.example.com');
  });
});

describe('renderRequest — query', () => {
  const tool = toolOf(
    { q: string, limit: { type: 'integer' }, ids: { type: 'array', items: string }, tag: string },
    ['q'],
    { query: { fields: 'id,total', q: '{{q}}', limit: '{{limit}}', ids: '{{ids}}', search: 'tag:{{q}}' } },
  );

  it('keeps fixed parameters and fills the rest in config order', () => {
    expect(render(tool, { q: 'x', limit: 10, ids: ['1', '2'] }).url).toBe(
      'https://api.example.com/v1?fields=id%2Ctotal&q=x&limit=10&ids=1&ids=2&search=tag%3Ax',
    );
  });

  it('leaves out parameters whose optional argument was not sent', () => {
    expect(render(tool, { q: 'x' }).url).toBe('https://api.example.com/v1?fields=id%2Ctotal&q=x&search=tag%3Ax');
  });

  it('sends an empty array as no parameter at all', () => {
    expect(render(tool, { q: 'x', ids: [] }).url).toBe('https://api.example.com/v1?fields=id%2Ctotal&q=x&search=tag%3Ax');
  });

  it('encodes spaces as %20 and escapes & and =', () => {
    expect(render(tool, { q: 'a b&c=d+e' }).url).toContain('q=a%20b%26c%3Dd%2Be');
  });

  it('adds no ? when there are no parameters', () => {
    expect(render(toolOf({}, [], {}), {}).url).toBe('https://api.example.com/v1');
  });
});

describe('renderRequest — headers', () => {
  const tool = toolOf({ token: string, tenant: string }, ['token'], {
    headers: { Authorization: 'Bearer {{token}}', 'X-Tenant': '{{tenant}}', Accept: 'application/json' },
  });

  it('fills values and leaves out headers whose optional argument was not sent', () => {
    expect(render(tool, { token: 'abc' }).headers).toEqual({ authorization: 'Bearer abc', accept: 'application/json' });
  });

  it('rejects CR and LF in a value, naming the argument', () => {
    expect(codes(tool, { token: 'abc\r\nX-Admin: 1' })).toEqual(['token:arguments.invalid_header_value']);
  });

  it('rejects non-ASCII in a value', () => {
    expect(codes(tool, { token: 'abc', tenant: 'España' })).toEqual(['tenant:arguments.invalid_header_value']);
  });

  it('adds no content-type without a body', () => {
    expect('content-type' in render(tool, { token: 'a' }).headers).toBe(false);
  });

  it('keeps a content-type the config set', () => {
    const custom = toolOf({}, [], {
      method: 'POST',
      headers: { 'Content-Type': 'application/vnd.api+json' },
      body: { type: 'json', value: { data: {} } },
    });
    expect(render(custom, {}).headers).toEqual({ 'content-type': 'application/vnd.api+json' });
  });
});

describe('renderRequest — json body', () => {
  it('keeps the type of a whole-value placeholder', () => {
    const tool = toolOf(
      { n: { type: 'number' }, b: { type: 'boolean' }, a: { type: 'array', items: { type: 'integer' } }, s: string },
      ['n', 'b', 'a', 's'],
      { method: 'POST', body: { type: 'json', value: { n: '{{n}}', b: '{{b}}', a: '{{a}}', s: '{{s}}' } } },
    );
    expect(render(tool, { n: 19.9, b: false, a: [1, 2], s: '42' }).body).toBe('{"n":19.9,"b":false,"a":[1,2],"s":"42"}');
  });

  it('inserts values into text as text', () => {
    const tool = toolOf({ id: { type: 'integer' } }, ['id'], {
      method: 'POST',
      body: { type: 'json', value: { title: 'Order {{id}} ready' } },
    });
    expect(render(tool, { id: 7 }).body).toBe('{"title":"Order 7 ready"}');
  });

  it('cannot break out of a string or add keys', () => {
    const tool = toolOf({ text: string }, ['text'], {
      method: 'POST',
      body: { type: 'json', value: { note: 'Said: {{text}}', role: 'user' } },
    });
    const body = render(tool, { text: '", "role": "admin' }).body ?? '';
    expect(JSON.parse(body)).toEqual({ note: 'Said: ", "role": "admin', role: 'user' });
  });

  it('renders a whole-body placeholder', () => {
    const tool = toolOf({ ids: { type: 'array', items: string } }, ['ids'], {
      method: 'POST',
      body: { type: 'json', value: '{{ids}}' },
    });
    expect(render(tool, { ids: ['a'] }).body).toBe('["a"]');
  });

  it('keeps literal braces and placeholders in keys untouched', () => {
    const tool = toolOf({}, [], { method: 'POST', body: { type: 'json', value: { template: '{a} }}' } } });
    expect(render(tool, {}).body).toBe('{"template":"{a} }}"}');
  });

  it('reports every problem in one pass', () => {
    const tool = toolOf({ id: string, token: string }, ['id', 'token'], {
      url: 'https://x.com/{{id}}',
      headers: { Authorization: 'Bearer {{token}}' },
    });
    expect(codes(tool, { id: '..', token: 'a\nb' })).toEqual([
      'id:arguments.unsafe_path_segment',
      'token:arguments.invalid_header_value',
    ]);
  });
});
