import { checkValue } from '../arguments.js';
import { failed, issue, type Checked, type HttpToolIssue, type Path } from '../issues.js';
import { NAME } from '../placeholders.js';
import { isRecord } from '../util.js';

// The subset of JSON Schema a tool's arguments are described with. Hand-written types:
// `inputSchema` is JSON Schema that the AI reads as is, not a zod schema.

interface Annotations {
  title?: string;
  description?: string;
  /** Must satisfy its own property. */
  default?: unknown;
}

export interface StringProperty extends Annotations {
  type: 'string';
  enum?: string[];
  minLength?: number;
  maxLength?: number;
  /** Shown to the AI, never enforced. */
  format?: string;
}

export interface NumberProperty extends Annotations {
  type: 'number' | 'integer';
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
}

export interface BooleanProperty extends Annotations {
  type: 'boolean';
}

export type ScalarProperty = StringProperty | NumberProperty | BooleanProperty;

export interface ArrayProperty extends Annotations {
  type: 'array';
  items: ScalarProperty;
  minItems?: number;
  maxItems?: number;
}

export type PropertySchema = ScalarProperty | ArrayProperty;

export interface InputSchema {
  type: 'object';
  title?: string;
  description?: string;
  properties: Record<string, PropertySchema>;
  required: string[];
  additionalProperties: false;
}

type PropertyType = PropertySchema['type'];

const ANNOTATIONS = ['title', 'description', 'default'];
const BOUNDS = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'];

/**
 * The keywords each type accepts, in the order they are stored. No `pattern`: a regex
 * written by the admin and run on the AI's input can block the server (ReDoS).
 */
const KEYWORDS: Record<PropertyType, string[]> = {
  string: ['type', ...ANNOTATIONS, 'enum', 'minLength', 'maxLength', 'format'],
  number: ['type', ...ANNOTATIONS, ...BOUNDS],
  integer: ['type', ...ANNOTATIONS, ...BOUNDS],
  boolean: ['type', ...ANNOTATIONS],
  array: ['type', ...ANNOTATIONS, 'items', 'minItems', 'maxItems'],
};

const ROOT_KEYWORDS = ['type', 'title', 'description', 'properties', 'required', 'additionalProperties'];

const isString = (value: unknown) => typeof value === 'string';
const isCount = (value: unknown) => Number.isInteger(value) && (value as number) >= 0;
const isNumber = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
const isEnum = (value: unknown) =>
  Array.isArray(value) && value.length > 0 && value.every(isString) && new Set(value).size === value.length;

/** What the value of each keyword must be. `type`, `default` and `items` are checked on their own. */
const VALUE_RULES: Record<string, [check: (value: unknown) => boolean, expected: string]> = {
  title: [isString, 'a string'],
  description: [isString, 'a string'],
  format: [isString, 'a string'],
  enum: [isEnum, 'a non-empty list of different strings'],
  minLength: [isCount, 'a non-negative integer'],
  maxLength: [isCount, 'a non-negative integer'],
  minItems: [isCount, 'a non-negative integer'],
  maxItems: [isCount, 'a non-negative integer'],
  minimum: [isNumber, 'a number'],
  maximum: [isNumber, 'a number'],
  exclusiveMinimum: [isNumber, 'a number'],
  exclusiveMaximum: [isNumber, 'a number'],
};

/** A minimum above its maximum is a property nothing can satisfy. */
const RANGES = [
  ['minLength', 'maxLength'],
  ['minimum', 'maximum'],
  ['minItems', 'maxItems'],
] as const;

const unsupported = (path: Path, message: string) => issue(path, 'input_schema.unsupported', message);
const invalid = (path: Path, message: string) => issue(path, 'input_schema.invalid_value', message);

function parseProperty(raw: unknown, path: Path, allowArray: boolean): Checked<PropertySchema> {
  if (!isRecord(raw)) return failed(path, 'input_schema.invalid_value', 'A property must be an object with a "type"');

  const types = Object.keys(KEYWORDS).filter((type) => allowArray || type !== 'array') as PropertyType[];
  const type = raw.type as PropertyType;
  if (!types.includes(type)) {
    return failed([...path, 'type'], 'input_schema.unsupported', `"type" must be one of ${types.join(', ')}; got ${JSON.stringify(raw.type)}`);
  }

  const errors: HttpToolIssue[] = [];
  for (const key of Object.keys(raw)) {
    if (!KEYWORDS[type].includes(key)) errors.push(unsupported([...path, key], `"${key}" is not supported in a ${type} property`));
  }

  const property: Record<string, unknown> = {};
  for (const key of KEYWORDS[type]) {
    if (!(key in raw)) continue;
    if (key === 'items') {
      const items = parseProperty(raw.items, [...path, 'items'], false);
      if (items.ok) property.items = items.value;
      else errors.push(...items.errors);
      continue;
    }
    const rule = VALUE_RULES[key];
    if (rule && !rule[0](raw[key])) errors.push(invalid([...path, key], `"${key}" must be ${rule[1]}`));
    property[key] = raw[key];
  }

  if (type === 'array' && !('items' in raw)) errors.push(invalid([...path, 'items'], 'An array property needs "items"'));
  for (const [min, max] of RANGES) {
    const [low, high] = [raw[min], raw[max]];
    if (typeof low === 'number' && typeof high === 'number' && low > high) {
      errors.push(issue([...path, min], 'input_schema.invalid_range', `"${min}" is greater than "${max}"`));
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  // The default is what is sent when the AI says nothing, so it must be something the AI could send.
  if ('default' in raw) {
    const problems = checkValue(property as unknown as PropertySchema, raw.default, []);
    if (problems.length > 0) {
      const reasons = problems.map((problem) => problem.message).join('; ');
      return failed([...path, 'default'], 'input_schema.invalid_default', `Invalid default: ${reasons}`);
    }
  }
  return { ok: true, value: property as unknown as PropertySchema };
}

/**
 * Checks an `inputSchema` against the supported subset and returns it canonical. Anything
 * outside the subset is refused, never ignored: the AI would trust a constraint nobody checks.
 */
export function parseInputSchema(raw: unknown): Checked<InputSchema> {
  if (!isRecord(raw)) return failed([], 'input_schema.invalid_value', 'inputSchema must be an object');

  const errors: HttpToolIssue[] = [];
  for (const key of Object.keys(raw)) {
    if (!ROOT_KEYWORDS.includes(key)) errors.push(unsupported([key], `"${key}" is not supported in the root of inputSchema`));
  }
  if (raw.type !== 'object') errors.push(invalid(['type'], 'The root "type" must be "object"'));
  for (const key of ['title', 'description']) {
    if (key in raw && !isString(raw[key])) errors.push(invalid([key], `"${key}" must be a string`));
  }
  if ('additionalProperties' in raw && raw.additionalProperties !== false) {
    errors.push(unsupported(['additionalProperties'], '"additionalProperties" can only be false'));
  }

  const properties: Record<string, PropertySchema> = {};
  const rawProperties = raw.properties ?? {};
  if (!isRecord(rawProperties)) errors.push(invalid(['properties'], '"properties" must be an object'));
  else {
    for (const [name, value] of Object.entries(rawProperties)) {
      if (!NAME.test(name)) {
        errors.push(
          issue(['properties', name], 'input_schema.invalid_property_name', `"${name}" must use only letters, digits and underscores, and not start with a digit`),
        );
        continue;
      }
      const property = parseProperty(value, ['properties', name], true);
      if (property.ok) properties[name] = property.value;
      else errors.push(...property.errors);
    }
  }

  const required = raw.required ?? [];
  if (!Array.isArray(required) || !required.every(isString)) {
    errors.push(invalid(['required'], '"required" must be a list of property names'));
  } else {
    if (new Set(required).size !== required.length) errors.push(invalid(['required'], '"required" has repeated names'));
    required.forEach((name, index) => {
      if (isRecord(rawProperties) && !(name in rawProperties)) {
        errors.push(issue(['required', index], 'input_schema.unknown_required', `"${name}" is not a property`));
      }
    });
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      type: 'object',
      ...(isString(raw.title) ? { title: raw.title as string } : {}),
      ...(isString(raw.description) ? { description: raw.description as string } : {}),
      properties,
      // In property order, so the stored form does not depend on how it was typed.
      required: Object.keys(properties).filter((name) => (required as string[]).includes(name)),
      additionalProperties: false,
    },
  };
}
