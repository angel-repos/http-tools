import { describe, expect, it } from 'vitest';

import { parseInputSchema } from '../../src/definition/input-schema.js';

const ok = (raw: unknown) => {
  const result = parseInputSchema(raw);
  if (!result.ok) throw new Error(`expected valid: ${JSON.stringify(result.errors)}`);
  return result.value;
};

const codes = (raw: unknown): string[] => {
  const result = parseInputSchema(raw);
  if (result.ok) throw new Error('expected invalid');
  return result.errors.map((e) => `${e.field}:${e.code}`);
};

const withProperty = (property: unknown) => ({ type: 'object', properties: { p: property } });

describe('inputSchema — canonical form', () => {
  it('fills properties, required and additionalProperties', () => {
    expect(ok({ type: 'object' })).toEqual({
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    });
  });

  it('emits root and property keys in a fixed order', () => {
    const schema = ok({
      additionalProperties: false,
      required: ['limit'],
      properties: { limit: { maximum: 100, description: 'Page size', type: 'integer', minimum: 1 } },
      description: 'List orders',
      type: 'object',
    });
    expect(Object.keys(schema)).toEqual(['type', 'description', 'properties', 'required', 'additionalProperties']);
    expect(Object.keys(schema.properties.limit ?? {})).toEqual(['type', 'description', 'minimum', 'maximum']);
  });

  it('lists required names in property order, whatever order they were typed in', () => {
    const schema = ok({
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'string' }, c: { type: 'string' } },
      required: ['c', 'a'],
    });
    expect(schema.required).toEqual(['a', 'c']);
  });

  it('keeps property order, which is the order the AI reads them in', () => {
    const schema = ok({ type: 'object', properties: { z: { type: 'string' }, a: { type: 'string' } } });
    expect(Object.keys(schema.properties)).toEqual(['z', 'a']);
  });

  it('accepts every supported property type with its keywords', () => {
    const schema = ok({
      type: 'object',
      title: 'Create issue',
      properties: {
        summary: { type: 'string', title: 'Summary', minLength: 1, maxLength: 255 },
        priority: { type: 'string', enum: ['High', 'Medium', 'Low'], default: 'Medium' },
        due: { type: 'string', format: 'date' },
        estimate: { type: 'number', exclusiveMinimum: 0 },
        count: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
        notify: { type: 'boolean', default: false },
        labels: { type: 'array', items: { type: 'string', maxLength: 32 }, minItems: 1, maxItems: 5 },
      },
      required: ['summary'],
    });
    expect(Object.keys(schema.properties)).toHaveLength(7);
    expect(schema.properties.labels).toEqual({
      type: 'array',
      items: { type: 'string', maxLength: 32 },
      minItems: 1,
      maxItems: 5,
    });
  });
});

describe('inputSchema — root', () => {
  it('must be an object', () => {
    expect(codes('nope')).toEqual(['(root):input_schema.invalid_value']);
    expect(codes([])).toEqual(['(root):input_schema.invalid_value']);
  });

  it('must have type object', () => {
    expect(codes({ type: 'array' })).toEqual(['type:input_schema.invalid_value']);
    expect(codes({})).toEqual(['type:input_schema.invalid_value']);
  });

  it('rejects unsupported keywords by name', () => {
    expect(codes({ type: 'object', $defs: {}, oneOf: [] })).toEqual([
      '$defs:input_schema.unsupported',
      'oneOf:input_schema.unsupported',
    ]);
  });

  it('only accepts additionalProperties false', () => {
    expect(codes({ type: 'object', additionalProperties: true })).toEqual([
      'additionalProperties:input_schema.unsupported',
    ]);
  });

  it('rejects property names that cannot be a placeholder', () => {
    expect(codes({ type: 'object', properties: { 'user-id': { type: 'string' }, '1st': { type: 'string' } } })).toEqual([
      'properties.user-id:input_schema.invalid_property_name',
      'properties.1st:input_schema.invalid_property_name',
    ]);
  });

  it('rejects required names that are not properties', () => {
    expect(codes({ type: 'object', properties: { a: { type: 'string' } }, required: ['a', 'b'] })).toEqual([
      'required.1:input_schema.unknown_required',
    ]);
  });

  it('rejects repeated required names', () => {
    expect(codes({ type: 'object', properties: { a: { type: 'string' } }, required: ['a', 'a'] })).toEqual([
      'required:input_schema.invalid_value',
    ]);
  });
});

describe('inputSchema — properties', () => {
  it('rejects types outside the subset', () => {
    expect(codes(withProperty({ type: 'object', properties: {} }))).toEqual(['properties.p.type:input_schema.unsupported']);
    expect(codes(withProperty({ type: 'null' }))).toEqual(['properties.p.type:input_schema.unsupported']);
    expect(codes(withProperty({ type: ['string', 'null'] }))).toEqual(['properties.p.type:input_schema.unsupported']);
  });

  it('rejects a property without a type', () => {
    expect(codes(withProperty({ description: 'anything' }))).toEqual(['properties.p.type:input_schema.unsupported']);
    expect(codes(withProperty({ $ref: '#/$defs/user' }))).toEqual(['properties.p.type:input_schema.unsupported']);
  });

  it('rejects keywords that do not belong to the type', () => {
    expect(codes(withProperty({ type: 'string', minimum: 1 }))).toEqual(['properties.p.minimum:input_schema.unsupported']);
    expect(codes(withProperty({ type: 'boolean', enum: [true] }))).toEqual(['properties.p.enum:input_schema.unsupported']);
  });

  it('rejects keyword values of the wrong kind', () => {
    expect(codes(withProperty({ type: 'string', maxLength: -1, description: 3 }))).toEqual([
      'properties.p.description:input_schema.invalid_value',
      'properties.p.maxLength:input_schema.invalid_value',
    ]);
    expect(codes(withProperty({ type: 'number', minimum: '1' }))).toEqual(['properties.p.minimum:input_schema.invalid_value']);
  });

  it('rejects an empty or repeated enum', () => {
    expect(codes(withProperty({ type: 'string', enum: [] }))).toEqual(['properties.p.enum:input_schema.invalid_value']);
    expect(codes(withProperty({ type: 'string', enum: ['a', 'a'] }))).toEqual(['properties.p.enum:input_schema.invalid_value']);
    expect(codes(withProperty({ type: 'string', enum: [1, 2] }))).toEqual(['properties.p.enum:input_schema.invalid_value']);
  });

  it('rejects ranges nothing can satisfy', () => {
    expect(codes(withProperty({ type: 'string', minLength: 5, maxLength: 2 }))).toEqual([
      'properties.p.minLength:input_schema.invalid_range',
    ]);
    expect(codes(withProperty({ type: 'integer', minimum: 10, maximum: 1 }))).toEqual([
      'properties.p.minimum:input_schema.invalid_range',
    ]);
    expect(codes(withProperty({ type: 'array', items: { type: 'string' }, minItems: 3, maxItems: 1 }))).toEqual([
      'properties.p.minItems:input_schema.invalid_range',
    ]);
  });

  it('does not support pattern: a regex run on the model input is a ReDoS risk', () => {
    expect(codes(withProperty({ type: 'string', pattern: '^OPS-[0-9]+$' }))).toEqual([
      'properties.p.pattern:input_schema.unsupported',
    ]);
  });

  it('requires items on an array, and only scalar items', () => {
    expect(codes(withProperty({ type: 'array' }))).toEqual(['properties.p.items:input_schema.invalid_value']);
    expect(codes(withProperty({ type: 'array', items: { type: 'array', items: { type: 'string' } } }))).toEqual([
      'properties.p.items.type:input_schema.unsupported',
    ]);
  });

  it('accepts a default that satisfies its property', () => {
    expect(ok(withProperty({ type: 'integer', minimum: 1, default: 10 })).properties.p?.default).toBe(10);
    expect(ok(withProperty({ type: 'array', items: { type: 'string' }, default: [] })).properties.p?.default).toEqual([]);
  });

  it('rejects a default the AI would not be allowed to send', () => {
    expect(codes(withProperty({ type: 'string', enum: ['High', 'Low'], default: 'Medium' }))).toEqual([
      'properties.p.default:input_schema.invalid_default',
    ]);
    expect(codes(withProperty({ type: 'integer', default: '10' }))).toEqual([
      'properties.p.default:input_schema.invalid_default',
    ]);
    expect(codes(withProperty({ type: 'string', default: null }))).toEqual([
      'properties.p.default:input_schema.invalid_default',
    ]);
    expect(codes(withProperty({ type: 'array', items: { type: 'string' }, default: ['a', 1] }))).toEqual([
      'properties.p.default:input_schema.invalid_default',
    ]);
  });

  it('explains why the default is invalid', () => {
    const result = parseInputSchema(withProperty({ type: 'integer', maximum: 5, default: 9 }));
    expect(!result.ok && result.errors[0]?.message).toBe('Invalid default: Must be 5 or less');
  });

  it('reports errors inside items at their exact path', () => {
    expect(codes(withProperty({ type: 'array', items: { type: 'string', minLength: -1 } }))).toEqual([
      'properties.p.items.minLength:input_schema.invalid_value',
    ]);
  });
});
