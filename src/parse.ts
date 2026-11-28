import { fromZodError, HttpToolValidationError } from './errors.js';
import { checkTool, httpToolSchema, type HttpTool } from './tool.js';
import type { ParseResult } from './types/result.js';

/**
 * Validates and canonicalizes a tool definition. Never throws and never touches the
 * network. The returned value is what you persist: `config` goes to `lowcode_config` and
 * `inputSchema` to `definition.inputSchema`.
 *
 * Rules that need both halves only run once each half is valid on its own, so a broken
 * `inputSchema` does not also flood the result with "unknown placeholder" errors.
 */
export function parseHttpTool(input: unknown): ParseResult {
  const result = httpToolSchema.safeParse(input);
  if (!result.success) return { ok: false, errors: fromZodError(result.error) };

  const { errors, warnings } = checkTool(result.data);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: result.data, warnings };
}

/** Same as `parseHttpTool`, for callers that prefer an exception. */
export function assertHttpTool(input: unknown): HttpTool {
  const result = parseHttpTool(input);
  if (!result.ok) throw new HttpToolValidationError(result.errors);
  return result.value;
}
