/**
 * The subset of JSON Schema a tool's arguments can be described with. Written by hand
 * rather than inferred, because `inputSchema` is not a zod schema: it is JSON Schema that
 * the AI reads as is, and these types describe its canonical form after parsing.
 */

interface Annotations {
  title?: string;
  description?: string;
  /** Kept as written; whether it satisfies its own property is checked with the arguments. */
  default?: unknown;
}

export interface StringProperty extends Annotations {
  type: 'string';
  enum?: string[];
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  /** Informative only: shown to the AI, never enforced. */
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

export type PropertyType = PropertySchema['type'];

export interface InputSchema {
  type: 'object';
  title?: string;
  description?: string;
  properties: Record<string, PropertySchema>;
  required: string[];
  /** Always `false`: an argument nobody declared has nowhere to go. */
  additionalProperties: false;
}
