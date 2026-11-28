import * as z from 'zod';

import {
  containsPlaceholderSyntax,
  malformedPlaceholderMessage,
  parseTemplate,
} from '../template/placeholder.js';
import { isForbiddenHeader, isValidHeaderName, isValidHeaderValue } from './headers.js';
import { canonicalizeUrl } from './url.js';

/**
 * No `HEAD` or `OPTIONS`: a tool exists to bring something back. `QUERY` (RFC 10008) is a
 * safe, idempotent read that carries its query in the body; few servers support it yet,
 * so choosing it is up to the admin, like choosing `PATCH` over `PUT`.
 */
export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'QUERY'] as const;

/** Only JSON for now; the `type` discriminant leaves room for `form` and `text`. */
export const BODY_TYPES = ['json'] as const;

type Ctx = z.core.$RefinementCtx;
type Path = (string | number)[];

function report(ctx: Ctx, path: Path, code: string, message: string): void {
  ctx.addIssue({ code: 'custom', path, message, params: { code } });
}

function checkTemplate(ctx: Ctx, path: Path, text: string): void {
  const result = parseTemplate(text);
  if (!result.ok) report(ctx, path, 'placeholder.malformed', malformedPlaceholderMessage(text, result.index));
}

/** Returns whether the key is a plain literal, so callers can stop checking it otherwise. */
function checkLiteralKey(ctx: Ctx, path: Path, key: string): boolean {
  if (!containsPlaceholderSyntax(key)) return true;
  report(ctx, path, 'placeholder.not_allowed', `Placeholders are not allowed in names or keys ("${key}")`);
  return false;
}

const url = z.string().transform((value, ctx) => {
  const result = canonicalizeUrl(value);
  if (result.ok) return result.value;
  report(ctx, [], result.code, result.message);
  return z.NEVER;
});

/** Insertion order is kept: it is the order the parameters are sent in, and some APIs care. */
const query = z
  .record(z.string().min(1), z.string())
  .default({})
  .superRefine((params, ctx) => {
    for (const [key, value] of Object.entries(params)) {
      checkLiteralKey(ctx, [key], key);
      checkTemplate(ctx, [key], value);
    }
  });

/**
 * Names are case-insensitive in HTTP, so they are stored in lower case: `Accept` and
 * `accept` become the same key, and declaring both is an error rather than a silent
 * last-one-wins. Values are trimmed, which is what every runtime does when sending.
 */
const headers = z
  .record(z.string(), z.string())
  .default({})
  .transform((raw, ctx) => {
    const canonical: Record<string, string> = {};
    for (const [name, value] of Object.entries(raw)) {
      const lower = name.toLowerCase();
      if (!checkLiteralKey(ctx, [name], name)) continue;
      if (!isValidHeaderName(name)) {
        report(ctx, [name], 'header.invalid_name', `"${name}" is not a valid header name`);
        continue;
      }
      if (isForbiddenHeader(lower)) {
        report(ctx, [name], 'header.forbidden', `"${lower}" is managed by the HTTP client and cannot be set`);
        continue;
      }
      if (lower in canonical) {
        report(ctx, [name], 'header.duplicate', `"${lower}" is declared more than once`);
        continue;
      }
      if (!isValidHeaderValue(value)) {
        report(ctx, [name], 'header.invalid_value', 'Header values may only contain visible ASCII, spaces and tabs');
        continue;
      }
      checkTemplate(ctx, [name], value);
      canonical[lower] = value.trim();
    }
    return canonical;
  });

function checkJson(ctx: Ctx, path: Path, value: unknown): void {
  if (typeof value === 'string') return checkTemplate(ctx, path, value);
  if (Array.isArray(value)) {
    value.forEach((item, index) => checkJson(ctx, [...path, index], item));
    return;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      checkLiteralKey(ctx, [...path, key], key);
      checkJson(ctx, [...path, key], item);
    }
  }
}

const body = z
  .strictObject({
    type: z.enum(BODY_TYPES),
    value: z.json(),
  })
  .superRefine((value, ctx) => checkJson(ctx, ['value'], value.value));

/**
 * Strict at every level, root included: a config belongs to a single tool and is written
 * by the same API that reads it, so an unknown key is a typo (`heders`), not data from a
 * newer deployment that must survive a read-modify-write.
 */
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
      report(ctx, ['body'], 'body.not_allowed', 'A GET request cannot have a body');
    }
  });

/**
 * JSON Schema for building forms. Derived from the *input* side: the console submits what
 * a person typed, before canonicalization.
 */
export function httpToolJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(httpToolConfigSchema, { io: 'input' }) as Record<string, unknown>;
}

export type HttpToolConfig = z.output<typeof httpToolConfigSchema>;
export type HttpToolConfigInput = z.input<typeof httpToolConfigSchema>;
export type HttpMethod = (typeof HTTP_METHODS)[number];
export type BodyType = (typeof BODY_TYPES)[number];
