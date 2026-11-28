import { issue } from '../errors.js';
import type { HttpTool } from '../tool.js';
import type { HttpToolIssue } from '../types/issue.js';
import type { ArrayProperty, NumberProperty, PropertySchema, StringProperty } from './types.js';

type Path = (string | number)[];

export type ArgumentsResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; errors: HttpToolIssue[] };

/** `1 character`, `2 characters`: these messages are read by a model and by people. */
const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** What a value is, in the words the error messages use. */
function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number' && Number.isInteger(value)) return 'integer';
  return typeof value;
}

function checkString(property: StringProperty, value: string, path: Path): HttpToolIssue[] {
  const errors: HttpToolIssue[] = [];
  if (property.enum && !property.enum.includes(value)) {
    errors.push(issue(path, 'arguments.not_in_enum', `Must be one of ${property.enum.map((v) => JSON.stringify(v)).join(', ')}`));
  }
  // JSON Schema counts characters, not UTF-16 units: an emoji is one, not two.
  const length = [...value].length;
  if (property.minLength !== undefined && length < property.minLength) {
    errors.push(issue(path, 'arguments.too_short', `Must have at least ${count(property.minLength, 'character')}`));
  }
  if (property.maxLength !== undefined && length > property.maxLength) {
    errors.push(issue(path, 'arguments.too_long', `Must have at most ${count(property.maxLength, 'character')}`));
  }
  // Not anchored, as JSON Schema specifies: `^` and `$` are up to whoever wrote the pattern.
  if (property.pattern !== undefined && !new RegExp(property.pattern, 'u').test(value)) {
    errors.push(issue(path, 'arguments.pattern_mismatch', `Must match the pattern ${property.pattern}`));
  }
  return errors;
}

function checkNumber(property: NumberProperty, value: number, path: Path): HttpToolIssue[] {
  const errors: HttpToolIssue[] = [];
  const { minimum, maximum, exclusiveMinimum, exclusiveMaximum } = property;
  if (minimum !== undefined && value < minimum) {
    errors.push(issue(path, 'arguments.too_small', `Must be ${minimum} or more`));
  }
  if (exclusiveMinimum !== undefined && value <= exclusiveMinimum) {
    errors.push(issue(path, 'arguments.too_small', `Must be greater than ${exclusiveMinimum}`));
  }
  if (maximum !== undefined && value > maximum) {
    errors.push(issue(path, 'arguments.too_large', `Must be ${maximum} or less`));
  }
  if (exclusiveMaximum !== undefined && value >= exclusiveMaximum) {
    errors.push(issue(path, 'arguments.too_large', `Must be less than ${exclusiveMaximum}`));
  }
  return errors;
}

function checkArray(property: ArrayProperty, value: unknown[], path: Path): HttpToolIssue[] {
  const errors: HttpToolIssue[] = [];
  if (property.minItems !== undefined && value.length < property.minItems) {
    errors.push(issue(path, 'arguments.too_few_items', `Must have at least ${count(property.minItems, 'item')}`));
  }
  if (property.maxItems !== undefined && value.length > property.maxItems) {
    errors.push(issue(path, 'arguments.too_many_items', `Must have at most ${count(property.maxItems, 'item')}`));
  }
  value.forEach((item, index) => errors.push(...checkValue(property.items, item, [...path, index])));
  return errors;
}

/**
 * Checks one value against one property. No coercion: `"5"` is not a number and `1` is not
 * `true`. An AI that sends the wrong type gets an error it can correct, rather than a guess
 * that reaches the remote API.
 */
export function checkValue(property: PropertySchema, value: unknown, path: Path): HttpToolIssue[] {
  const wrongType = (expected: string) => [
    issue(path, 'arguments.invalid_type', `Expected ${expected}, received ${describe(value)}`),
  ];

  switch (property.type) {
    case 'string':
      return typeof value === 'string' ? checkString(property, value, path) : wrongType('string');
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? checkNumber(property, value, path) : wrongType('number');
    case 'integer':
      return Number.isInteger(value) ? checkNumber(property, value as number, path) : wrongType('integer');
    case 'boolean':
      return typeof value === 'boolean' ? [] : wrongType('boolean');
    case 'array':
      return Array.isArray(value) ? checkArray(property, value, path) : wrongType('array');
  }
}

/**
 * Validates the arguments an AI sent and fills in defaults. The returned object has every
 * property that ends up with a value, in `inputSchema` order; an optional property with no
 * value and no default is simply absent, and rendering omits whatever it fed.
 *
 * `null` on an optional property counts as not sent. Models routinely send `null` for the
 * fields they mean to skip, and there is no null type to validate it against.
 */
export function validateArguments(tool: HttpTool, args: unknown): ArgumentsResult {
  // MCP lets a client leave `arguments` out entirely when it has nothing to send.
  const input = args === undefined ? {} : args;
  if (!isRecord(input)) {
    return { ok: false, errors: [issue([], 'arguments.not_an_object', `Arguments must be an object, received ${describe(input)}`)] };
  }

  const { properties, required } = tool.inputSchema;
  const errors: HttpToolIssue[] = [];
  const value: Record<string, unknown> = {};

  for (const name of Object.keys(input)) {
    if (!(name in properties)) errors.push(issue([name], 'arguments.unknown_property', `"${name}" is not an argument of this tool`));
  }

  for (const [name, property] of Object.entries(properties)) {
    const sent = input[name];
    const isRequired = required.includes(name);

    if (sent === undefined || (sent === null && !isRequired)) {
      if (isRequired) errors.push(issue([name], 'arguments.required', `"${name}" is required`));
      // A copy, so a caller mutating the result can never change the stored default.
      else if (property.default !== undefined) value[name] = structuredClone(property.default);
      continue;
    }

    const found = checkValue(property, sent, [name]);
    if (found.length > 0) errors.push(...found);
    else value[name] = sent;
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, value };
}
