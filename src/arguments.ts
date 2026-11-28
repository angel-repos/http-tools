import type { ArrayProperty, NumberProperty, PropertySchema, StringProperty } from './definition/input-schema.js';
import type { HttpTool } from './definition/parse.js';
import { failed, issue, type Checked, type HttpToolIssue, type Path } from './issues.js';
import { isRecord } from './util.js';

export type ArgumentsResult = Checked<Record<string, unknown>>;

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** A value's type, in the words the error messages use. */
function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (Number.isInteger(value)) return 'integer';
  return typeof value;
}

function checkString(property: StringProperty, value: string, path: Path): HttpToolIssue[] {
  const errors: HttpToolIssue[] = [];
  const length = [...value].length; // Characters, not UTF-16 units: an emoji counts as one.
  if (property.enum && !property.enum.includes(value)) {
    errors.push(issue(path, 'arguments.not_in_enum', `Must be one of ${property.enum.map((v) => JSON.stringify(v)).join(', ')}`));
  }
  if (property.minLength !== undefined && length < property.minLength) {
    errors.push(issue(path, 'arguments.too_short', `Must have at least ${plural(property.minLength, 'character')}`));
  }
  if (property.maxLength !== undefined && length > property.maxLength) {
    errors.push(issue(path, 'arguments.too_long', `Must have at most ${plural(property.maxLength, 'character')}`));
  }
  return errors;
}

function checkNumber(property: NumberProperty, value: number, path: Path): HttpToolIssue[] {
  const { minimum, maximum, exclusiveMinimum, exclusiveMaximum } = property;
  const errors: HttpToolIssue[] = [];
  if (minimum !== undefined && value < minimum) errors.push(issue(path, 'arguments.too_small', `Must be ${minimum} or more`));
  if (exclusiveMinimum !== undefined && value <= exclusiveMinimum) {
    errors.push(issue(path, 'arguments.too_small', `Must be greater than ${exclusiveMinimum}`));
  }
  if (maximum !== undefined && value > maximum) errors.push(issue(path, 'arguments.too_large', `Must be ${maximum} or less`));
  if (exclusiveMaximum !== undefined && value >= exclusiveMaximum) {
    errors.push(issue(path, 'arguments.too_large', `Must be less than ${exclusiveMaximum}`));
  }
  return errors;
}

function checkArray(property: ArrayProperty, value: unknown[], path: Path): HttpToolIssue[] {
  const errors: HttpToolIssue[] = [];
  if (property.minItems !== undefined && value.length < property.minItems) {
    errors.push(issue(path, 'arguments.too_few_items', `Must have at least ${plural(property.minItems, 'item')}`));
  }
  if (property.maxItems !== undefined && value.length > property.maxItems) {
    errors.push(issue(path, 'arguments.too_many_items', `Must have at most ${plural(property.maxItems, 'item')}`));
  }
  value.forEach((item, index) => errors.push(...checkValue(property.items, item, [...path, index])));
  return errors;
}

/** One value against one property, with no coercion: `"5"` is not a number, `1` is not `true`. */
export function checkValue(property: PropertySchema, value: unknown, path: Path): HttpToolIssue[] {
  const wrongType = (expected: string) => [issue(path, 'arguments.invalid_type', `Expected ${expected}, received ${typeOf(value)}`)];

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
 * Validates what the AI sent and fills in defaults. The result has every argument that ends
 * up with a value, in `inputSchema` order; an optional one with no value is left out.
 *
 * `null` on an optional argument means "not sent": models often send it for fields they skip.
 */
export function validateArguments(tool: HttpTool, args: unknown): ArgumentsResult {
  const input = args === undefined ? {} : args; // MCP allows leaving `arguments` out.
  if (!isRecord(input)) return failed([], 'arguments.not_an_object', `Arguments must be an object, received ${typeOf(input)}`);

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
      // A copy, so changing the result never changes the stored default.
      else if (property.default !== undefined) value[name] = structuredClone(property.default);
      continue;
    }

    const problems = checkValue(property, sent, [name]);
    if (problems.length > 0) errors.push(...problems);
    else value[name] = sent;
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, value };
}
