import * as z from 'zod';

import { addToZod, issue, type Path } from '../issues.js';
import { parseTemplate } from '../placeholders.js';
import { isForbiddenHeader, isValidHeaderName, isValidHeaderValue } from './headers.js';
import { canonicalizeUrl } from './url.js';

/** No `HEAD` or `OPTIONS`: a tool exists to bring something back. `QUERY` is RFC 10008. */
export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'QUERY'] as const;

/** Only JSON for now; `type` leaves room for `form` and `text`. */
export const BODY_TYPES = ['json'] as const;

type Ctx = z.core.$RefinementCtx;

function checkTemplate(ctx: Ctx, path: Path, text: string): void {
  const parsed = parseTemplate(text);
  if (!parsed.ok) addToZod(ctx, parsed.errors, path);
}

/** Names and keys are always literal. Returns whether this one is. */
function checkLiteralKey(ctx: Ctx, path: Path, key: string): boolean {
  if (!key.includes('{{')) return true;
  addToZod(ctx, [issue(path, 'placeholder.not_allowed', `Placeholders are not allowed in names or keys ("${key}")`)]);
  return false;
}

function checkJson(ctx: Ctx, path: Path, value: unknown): void {
  if (typeof value === 'string') checkTemplate(ctx, path, value);
  else if (Array.isArray(value)) value.forEach((item, index) => checkJson(ctx, [...path, index], item));
  else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      checkLiteralKey(ctx, [...path, key], key);
      checkJson(ctx, [...path, key], item);
    }
  }
}

const url = z.string().transform((value, ctx) => {
  const result = canonicalizeUrl(value);
  if (result.ok) return result.value;
  addToZod(ctx, result.errors);
  return z.NEVER;
});

/** Kept in insertion order, which is the order the parameters are sent in. */
const query = z
  .record(z.string().min(1), z.string())
  .default({})
  .superRefine((params, ctx) => {
    for (const [key, value] of Object.entries(params)) {
      checkLiteralKey(ctx, [key], key);
      checkTemplate(ctx, [key], value);
    }
  });

/** Names are stored lower-cased, so `Accept` and `accept` collide instead of one silently winning. */
const headers = z
  .record(z.string(), z.string())
  .default({})
  .transform((raw, ctx) => {
    const canonical: Record<string, string> = {};
    for (const [name, value] of Object.entries(raw)) {
      const lower = name.toLowerCase();
      const fail = (code: string, message: string) => addToZod(ctx, [issue([name], code, message)]);

      if (!checkLiteralKey(ctx, [name], name)) continue;
      if (!isValidHeaderName(name)) fail('header.invalid_name', `"${name}" is not a valid header name`);
      else if (isForbiddenHeader(lower)) fail('header.forbidden', `"${lower}" is managed by the HTTP client and cannot be set`);
      else if (lower in canonical) fail('header.duplicate', `"${lower}" is declared more than once`);
      else if (!isValidHeaderValue(value)) fail('header.invalid_value', 'Header values may only contain visible ASCII, spaces and tabs');
      else {
        checkTemplate(ctx, [name], value);
        canonical[lower] = value.trim();
      }
    }
    return canonical;
  });

const body = z
  .strictObject({ type: z.enum(BODY_TYPES), value: z.json() })
  .superRefine((body, ctx) => checkJson(ctx, ['value'], body.value));

/** Strict everywhere: an unknown key in a tool's own config is a typo (`heders`). */
export const httpToolConfigSchema = z
  .strictObject({
    method: z.enum(HTTP_METHODS),
    url,
    query,
    headers,
    body: body.optional(),
  })
  .superRefine((config, ctx) => {
    if (config.method === 'GET' && config.body !== undefined) {
      addToZod(ctx, [issue(['body'], 'body.not_allowed', 'A GET request cannot have a body')]);
    }
  });

/** JSON Schema of the config as a person types it, before canonicalization: for forms. */
export function httpToolJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(httpToolConfigSchema, { io: 'input' }) as Record<string, unknown>;
}

export type HttpToolConfig = z.output<typeof httpToolConfigSchema>;
export type HttpToolConfigInput = z.input<typeof httpToolConfigSchema>;
export type HttpMethod = (typeof HTTP_METHODS)[number];
export type BodyType = (typeof BODY_TYPES)[number];
