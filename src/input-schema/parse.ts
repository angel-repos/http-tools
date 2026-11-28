import { issue } from '../errors.js';
import { PLACEHOLDER_NAME_PATTERN } from '../template/placeholder.js';
import type { HttpToolIssue } from '../types/issue.js';
import type { InputSchema, PropertySchema, PropertyType, ScalarProperty } from './types.js';
import { checkValue } from './validate.js';

type Path = (string | number)[];

export type InputSchemaResult = { ok: true; value: InputSchema } | { ok: false; errors: HttpToolIssue[] };

const ANNOTATIONS = ['title', 'description', 'default'] as const;

/**
 * Every keyword each type accepts. The order is also the order of the canonical output, so
 * two schemas that differ only in key order are stored identically.
 */
const KEYWORDS: Record<PropertyType, readonly string[]> = {
  string: ['type', ...ANNOTATIONS, 'enum', 'minLength', 'maxLength', 'pattern', 'format'],
  number: ['type', ...ANNOTATIONS, 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'],
  integer: ['type', ...ANNOTATIONS, 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'],
  boolean: ['type', ...ANNOTATIONS],
  array: ['type', ...ANNOTATIONS, 'items', 'minItems', 'maxItems'],
};

const ROOT_KEYWORDS = ['type', 'title', 'description', 'properties', 'required', 'additionalProperties'];

const SCALAR_TYPES: readonly PropertyType[] = ['string', 'number', 'integer', 'boolean'];
const ALL_TYPES: readonly PropertyType[] = [...SCALAR_TYPES, 'array'];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

class Checker {
  readonly errors: HttpToolIssue[] = [];

  unsupported(path: Path, message: string): void {
    this.errors.push(issue(path, 'input_schema.unsupported', message));
  }

  invalid(path: Path, message: string): void {
    this.errors.push(issue(path, 'input_schema.invalid_value', message));
  }

  /** Reports every key outside `allowed`, naming it, so `$ref` is not just "invalid". */
  onlyKeywords(raw: Record<string, unknown>, allowed: readonly string[], path: Path, where: string): void {
    for (const key of Object.keys(raw)) {
      if (!allowed.includes(key)) this.unsupported([...path, key], `"${key}" is not supported in ${where}`);
    }
  }

  string(raw: Record<string, unknown>, key: string, path: Path): void {
    if (key in raw && typeof raw[key] !== 'string') this.invalid([...path, key], `"${key}" must be a string`);
  }

  count(raw: Record<string, unknown>, key: string, path: Path): void {
    if (key in raw && !isCount(raw[key])) this.invalid([...path, key], `"${key}" must be a non-negative integer`);
  }

  number(raw: Record<string, unknown>, key: string, path: Path): void {
    if (key in raw && !isFiniteNumber(raw[key])) this.invalid([...path, key], `"${key}" must be a number`);
  }

  /** `min` above `max` makes the property impossible to satisfy. */
  range(raw: Record<string, unknown>, min: string, max: string, path: Path): void {
    const low = raw[min];
    const high = raw[max];
    if (typeof low === 'number' && typeof high === 'number' && low > high) {
      this.errors.push(issue([...path, min], 'input_schema.invalid_range', `"${min}" is greater than "${max}"`));
    }
  }
}

function checkEnum(checker: Checker, value: unknown, path: Path): void {
  const isStringList = Array.isArray(value) && value.every((item) => typeof item === 'string');
  if (!isStringList || value.length === 0) {
    checker.invalid(path, '"enum" must be a non-empty list of strings');
  } else if (new Set(value).size !== value.length) {
    checker.invalid(path, '"enum" has repeated values');
  }
}

function checkPattern(checker: Checker, value: unknown, path: Path): void {
  if (typeof value !== 'string') return checker.invalid(path, '"pattern" must be a string');
  try {
    // The `u` flag is what JSON Schema specifies: patterns are ECMA-262 with Unicode.
    new RegExp(value, 'u');
  } catch {
    checker.errors.push(issue(path, 'input_schema.invalid_pattern', `"${value}" is not a valid regular expression`));
  }
}

/** Copies the accepted keywords in canonical order, replacing `items` with its parsed form. */
function canonical(raw: Record<string, unknown>, type: PropertyType, items?: ScalarProperty): PropertySchema {
  const out: Record<string, unknown> = {};
  for (const key of KEYWORDS[type]) {
    if (key === 'items') out.items = items;
    else if (key in raw) out[key] = raw[key];
  }
  return out as unknown as PropertySchema;
}

function parseProperty(checker: Checker, raw: unknown, path: Path, allowArray: boolean): PropertySchema | undefined {
  if (!isRecord(raw)) {
    checker.invalid(path, 'A property must be an object with a "type"');
    return undefined;
  }

  const allowedTypes = allowArray ? ALL_TYPES : SCALAR_TYPES;
  const type = raw.type as PropertyType;
  if (!allowedTypes.includes(type)) {
    const expected = allowedTypes.join(', ');
    checker.unsupported([...path, 'type'], `"type" must be one of ${expected}; got ${JSON.stringify(raw.type)}`);
    return undefined;
  }

  const before = checker.errors.length;
  checker.onlyKeywords(raw, KEYWORDS[type], path, `a ${type} property`);
  checker.string(raw, 'title', path);
  checker.string(raw, 'description', path);

  let items: ScalarProperty | undefined;
  switch (type) {
    case 'string':
      if ('enum' in raw) checkEnum(checker, raw.enum, [...path, 'enum']);
      checker.count(raw, 'minLength', path);
      checker.count(raw, 'maxLength', path);
      checker.range(raw, 'minLength', 'maxLength', path);
      if ('pattern' in raw) checkPattern(checker, raw.pattern, [...path, 'pattern']);
      checker.string(raw, 'format', path);
      break;
    case 'number':
    case 'integer':
      for (const key of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']) checker.number(raw, key, path);
      checker.range(raw, 'minimum', 'maximum', path);
      break;
    case 'boolean':
      break;
    case 'array':
      if (!('items' in raw)) checker.invalid([...path, 'items'], 'An array property needs "items"');
      else items = parseProperty(checker, raw.items, [...path, 'items'], false) as ScalarProperty | undefined;
      checker.count(raw, 'minItems', path);
      checker.count(raw, 'maxItems', path);
      checker.range(raw, 'minItems', 'maxItems', path);
      break;
  }

  if (checker.errors.length > before) return undefined;
  const property = canonical(raw, type, items);

  // Checked with the same rules as an argument: a default is the value the request is sent
  // with when the AI says nothing, so it must be one the AI would have been allowed to send.
  if ('default' in raw) {
    const problems = checkValue(property, raw.default, []);
    if (problems.length > 0) {
      const reasons = problems.map((problem) => problem.message).join('; ');
      checker.errors.push(issue([...path, 'default'], 'input_schema.invalid_default', `Invalid default: ${reasons}`));
      return undefined;
    }
  }

  return property;
}

/**
 * Validates an `inputSchema` against the supported subset and returns its canonical form.
 * Anything outside the subset is rejected rather than ignored: a keyword we do not enforce
 * would make the AI believe in a constraint nobody checks.
 */
export function parseInputSchema(raw: unknown): InputSchemaResult {
  const checker = new Checker();

  if (!isRecord(raw)) {
    checker.invalid([], 'inputSchema must be an object');
    return { ok: false, errors: checker.errors };
  }

  checker.onlyKeywords(raw, ROOT_KEYWORDS, [], 'the root of inputSchema');
  if (raw.type !== 'object') checker.invalid(['type'], 'The root "type" must be "object"');
  checker.string(raw, 'title', []);
  checker.string(raw, 'description', []);
  if ('additionalProperties' in raw && raw.additionalProperties !== false) {
    checker.unsupported(['additionalProperties'], '"additionalProperties" can only be false');
  }

  const properties: Record<string, PropertySchema> = {};
  const rawProperties = raw.properties ?? {};
  if (!isRecord(rawProperties)) {
    checker.invalid(['properties'], '"properties" must be an object');
  } else {
    for (const [name, value] of Object.entries(rawProperties)) {
      const path = ['properties', name];
      if (!PLACEHOLDER_NAME_PATTERN.test(name)) {
        checker.errors.push(
          issue(path, 'input_schema.invalid_property_name', `"${name}" must use only letters, digits and underscores, and not start with a digit`),
        );
        continue;
      }
      const property = parseProperty(checker, value, path, true);
      if (property) properties[name] = property;
    }
  }

  const rawRequired = raw.required ?? [];
  if (!Array.isArray(rawRequired) || !rawRequired.every((item) => typeof item === 'string')) {
    checker.invalid(['required'], '"required" must be a list of property names');
  } else {
    if (new Set(rawRequired).size !== rawRequired.length) checker.invalid(['required'], '"required" has repeated names');
    rawRequired.forEach((name, index) => {
      if (isRecord(rawProperties) && !(name in rawProperties)) {
        checker.errors.push(issue(['required', index], 'input_schema.unknown_required', `"${name}" is not a property`));
      }
    });
  }

  if (checker.errors.length > 0) return { ok: false, errors: checker.errors };

  const required = rawRequired as string[];
  return {
    ok: true,
    value: {
      type: 'object',
      ...(typeof raw.title === 'string' ? { title: raw.title } : {}),
      ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
      properties,
      // Listed in property order, so the canonical form does not depend on how it was typed.
      required: Object.keys(properties).filter((name) => required.includes(name)),
      additionalProperties: false,
    },
  };
}
