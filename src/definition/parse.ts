import * as z from 'zod';

import { addToZod, fromZodError, HttpToolValidationError, issue, type HttpToolIssue } from '../issues.js';
import { findPlaceholders } from '../placeholders.js';
import { httpToolConfigSchema } from './config.js';
import { parseInputSchema, type InputSchema } from './input-schema.js';

const inputSchema = z.unknown().transform((value, ctx): InputSchema => {
  const result = parseInputSchema(value);
  if (result.ok) return result.value;
  addToZod(ctx, result.errors);
  return z.NEVER;
});

/** Stored in two columns, validated together: a placeholder is only right if its argument exists. */
export const httpToolSchema = z.strictObject({ inputSchema, config: httpToolConfigSchema });

export type HttpTool = z.output<typeof httpToolSchema>;
export type HttpToolInput = z.input<typeof httpToolSchema>;

export type ParseResult =
  | { ok: true; value: HttpTool; warnings: HttpToolIssue[] }
  | { ok: false; errors: HttpToolIssue[] };

/** The rules that need both halves: each placeholder against the argument it names. */
function checkPlaceholders(tool: HttpTool): { errors: HttpToolIssue[]; warnings: HttpToolIssue[] } {
  const errors: HttpToolIssue[] = [];
  const warnings: HttpToolIssue[] = [];
  const { properties, required } = tool.inputSchema;
  const used = new Set<string>();

  for (const site of findPlaceholders(tool.config)) {
    const path = ['config', ...site.path];
    const property = properties[site.name];
    if (property === undefined) {
      errors.push(issue(path, 'placeholder.unknown', `"{{${site.name}}}" is not a property of inputSchema`));
      continue;
    }
    used.add(site.name);

    const alwaysHasValue = required.includes(site.name) || property.default !== undefined;
    if (!alwaysHasValue && !site.omittable) {
      errors.push(
        issue(
          path,
          'placeholder.optional_not_omittable',
          `"${site.name}" is optional and has no default, but it sits where it cannot be left out; make it required, give it a default, or use it as a whole value`,
        ),
      );
    }

    // An array renders as a repeated query key or a JSON array, and nowhere else.
    if (property.type === 'array' && !(site.whole && (site.context === 'query' || site.context === 'body'))) {
      errors.push(issue(path, 'placeholder.not_scalar', `"${site.name}" is an array; it can only be a whole query or body value`));
    }
  }

  for (const name of Object.keys(properties)) {
    if (!used.has(name)) {
      warnings.push(
        issue(['inputSchema', 'properties', name], 'placeholder.unused_property', `"${name}" is never used: the AI will fill it and it will go nowhere`),
      );
    }
  }
  if (tool.config.url.startsWith('http:')) {
    warnings.push(issue(['config', 'url'], 'url.insecure', 'The request is sent unencrypted over http'));
  }
  return { errors, warnings };
}

/**
 * Validates a tool definition and returns it canonical, ready to store. Never throws and
 * never touches the network. The cross-check only runs once both halves are valid, so a
 * broken `inputSchema` does not also produce a list of "unknown placeholder" errors.
 */
export function parseHttpTool(input: unknown): ParseResult {
  const result = httpToolSchema.safeParse(input);
  if (!result.success) return { ok: false, errors: fromZodError(result.error) };

  const { errors, warnings } = checkPlaceholders(result.data);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: result.data, warnings };
}

/** `parseHttpTool` for callers that prefer an exception. */
export function assertHttpTool(input: unknown): HttpTool {
  const result = parseHttpTool(input);
  if (!result.ok) throw new HttpToolValidationError(result.errors);
  return result.value;
}
