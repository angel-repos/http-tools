import { describe, expect, it } from 'vitest';

import { assertHttpTool, validateArguments } from '@axium-lab/http-tools';

/** A tool whose only interesting part is its inputSchema; every property is used in the body. */
const toolWith = (properties: Record<string, unknown>, required: string[] = []) =>
  assertHttpTool({
    inputSchema: { type: 'object', properties, required },
    config: {
      method: 'POST',
      url: 'https://api.example.com/v1/items',
      body: { type: 'json', value: Object.fromEntries(Object.keys(properties).map((name) => [name, `{{${name}}}`])) },
    },
  });

const jira = toolWith(
  {
    summary: { type: 'string', minLength: 1, maxLength: 255 },
    description: { type: 'string' },
    priority: { type: 'string', enum: ['High', 'Medium', 'Low'], default: 'Medium' },
    labels: { type: 'array', items: { type: 'string' }, default: ['axium'] },
    notify: { type: 'boolean' },
  },
  ['summary', 'description'],
);

const ok = (tool: ReturnType<typeof toolWith>, args: unknown) => {
  const result = validateArguments(tool, args);
  if (!result.ok) throw new Error(`expected valid: ${JSON.stringify(result.errors)}`);
  return result.value;
};

const codes = (tool: ReturnType<typeof toolWith>, args: unknown): string[] => {
  const result = validateArguments(tool, args);
  if (result.ok) throw new Error('expected invalid');
  return result.errors.map((e) => `${e.field}:${e.code}`);
};

describe('validateArguments — the object', () => {
  it('fills defaults and leaves optional arguments without one absent', () => {
    expect(ok(jira, { summary: 'DB down', description: 'pg timeout' })).toEqual({
      summary: 'DB down',
      description: 'pg timeout',
      priority: 'Medium',
      labels: ['axium'],
    });
  });

  it('returns properties in inputSchema order, whatever order they were sent in', () => {
    const value = ok(jira, { notify: true, description: 'd', summary: 's' });
    expect(Object.keys(value)).toEqual(['summary', 'description', 'priority', 'labels', 'notify']);
  });

  it('keeps a value that was sent over the default', () => {
    expect(ok(jira, { summary: 's', description: 'd', priority: 'High' }).priority).toBe('High');
  });

  it('copies defaults, so mutating the result cannot change the tool', () => {
    const value = ok(jira, { summary: 's', description: 'd' });
    (value.labels as string[]).push('mutated');
    expect(ok(jira, { summary: 's', description: 'd' }).labels).toEqual(['axium']);
  });

  it('treats missing arguments as an empty object', () => {
    expect(ok(toolWith({ q: { type: 'string', default: '*' } }), undefined)).toEqual({ q: '*' });
  });

  it('rejects arguments that are not an object', () => {
    expect(codes(jira, null)).toEqual(['(root):arguments.not_an_object']);
    expect(codes(jira, ['a'])).toEqual(['(root):arguments.not_an_object']);
    expect(codes(jira, 'summary')).toEqual(['(root):arguments.not_an_object']);
  });

  it('rejects arguments the tool does not declare', () => {
    expect(codes(jira, { summary: 's', description: 'd', currency: 'USD' })).toEqual([
      'currency:arguments.unknown_property',
    ]);
  });

  it('reports every missing required argument', () => {
    expect(codes(jira, {})).toEqual(['summary:arguments.required', 'description:arguments.required']);
  });

  it('reports every problem at once', () => {
    expect(codes(jira, { summary: '', priority: 'Urgent', extra: 1 })).toEqual([
      'extra:arguments.unknown_property',
      'summary:arguments.too_short',
      'description:arguments.required',
      'priority:arguments.not_in_enum',
    ]);
  });
});

describe('validateArguments — null', () => {
  it('counts null on an optional argument as not sent', () => {
    expect(ok(jira, { summary: 's', description: 'd', priority: null, notify: null })).toEqual({
      summary: 's',
      description: 'd',
      priority: 'Medium',
      labels: ['axium'],
    });
  });

  it('rejects null on a required argument', () => {
    expect(codes(jira, { summary: null, description: 'd' })).toEqual(['summary:arguments.invalid_type']);
  });

  it('rejects null inside an array', () => {
    expect(codes(toolWith({ ids: { type: 'array', items: { type: 'string' } } }), { ids: ['a', null] })).toEqual([
      'ids.1:arguments.invalid_type',
    ]);
  });
});

describe('validateArguments — types, without coercion', () => {
  const types = toolWith({
    s: { type: 'string' },
    n: { type: 'number' },
    i: { type: 'integer' },
    b: { type: 'boolean' },
    a: { type: 'array', items: { type: 'integer' } },
  });

  it('accepts every type', () => {
    expect(ok(types, { s: 'x', n: 1.5, i: 3, b: false, a: [1, 2] })).toEqual({ s: 'x', n: 1.5, i: 3, b: false, a: [1, 2] });
  });

  it('accepts an integral number as integer, including 1.0', () => {
    expect(ok(types, { i: 1.0 }).i).toBe(1);
  });

  it('rejects the right value in the wrong type', () => {
    expect(codes(types, { s: 5, n: '5', i: 1.5, b: 'true', a: '1,2' })).toEqual([
      's:arguments.invalid_type',
      'n:arguments.invalid_type',
      'i:arguments.invalid_type',
      'b:arguments.invalid_type',
      'a:arguments.invalid_type',
    ]);
  });

  it('says what it expected and what it got', () => {
    const result = validateArguments(types, { n: '5' });
    expect(!result.ok && result.errors[0]?.message).toBe('Expected number, received string');
  });

  it('reports bad items at their index', () => {
    expect(codes(types, { a: [1, 'two', 3.5] })).toEqual(['a.1:arguments.invalid_type', 'a.2:arguments.invalid_type']);
  });
});

describe('validateArguments — constraints', () => {
  it('string length counts characters, not UTF-16 units', () => {
    const tool = toolWith({ s: { type: 'string', maxLength: 2 } });
    expect(ok(tool, { s: '👍👍' }).s).toBe('👍👍');
    expect(codes(tool, { s: 'abc' })).toEqual(['s:arguments.too_long']);
  });

  it('pattern is not anchored unless the pattern says so', () => {
    const loose = toolWith({ s: { type: 'string', pattern: '[0-9]+' } });
    const anchored = toolWith({ s: { type: 'string', pattern: '^[0-9]+$' } });
    expect(ok(loose, { s: 'order 42' }).s).toBe('order 42');
    expect(codes(anchored, { s: 'order 42' })).toEqual(['s:arguments.pattern_mismatch']);
  });

  it('inclusive and exclusive bounds', () => {
    const tool = toolWith({ n: { type: 'number', minimum: 1, exclusiveMaximum: 10 } });
    expect(ok(tool, { n: 1 }).n).toBe(1);
    expect(codes(tool, { n: 0.5 })).toEqual(['n:arguments.too_small']);
    expect(codes(tool, { n: 10 })).toEqual(['n:arguments.too_large']);
  });

  it('says character and item in singular for a limit of one', () => {
    const tool = toolWith({ s: { type: 'string', minLength: 1 }, a: { type: 'array', items: { type: 'string' }, maxItems: 1 } });
    const result = validateArguments(tool, { s: '', a: ['x', 'y'] });
    expect(!result.ok && result.errors.map((e) => e.message)).toEqual([
      'Must have at least 1 character',
      'Must have at most 1 item',
    ]);
  });

  it('array size', () => {
    const tool = toolWith({ a: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 2 } });
    expect(codes(tool, { a: [] })).toEqual(['a:arguments.too_few_items']);
    expect(codes(tool, { a: ['x', 'y', 'z'] })).toEqual(['a:arguments.too_many_items']);
  });

  it('item constraints apply to each item', () => {
    const tool = toolWith({ a: { type: 'array', items: { type: 'string', enum: ['x', 'y'] } } });
    expect(codes(tool, { a: ['x', 'z'] })).toEqual(['a.1:arguments.not_in_enum']);
  });

  it('rejects non-finite numbers', () => {
    expect(codes(toolWith({ n: { type: 'number' } }), { n: Number.NaN })).toEqual(['n:arguments.invalid_type']);
  });
});
