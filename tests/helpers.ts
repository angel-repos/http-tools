import { httpToolConfigSchema, type HttpToolConfig } from '../src/definition/config.js';
import { fromZodError } from '../src/issues.js';

const BASE = { method: 'GET', url: 'https://api.example.com/v1/items' };

/** Parses a config built from a valid base plus the given overrides. */
export const parseConfig = (overrides: Record<string, unknown>) =>
  httpToolConfigSchema.safeParse({ ...BASE, ...overrides });

export const ok = (overrides: Record<string, unknown>): HttpToolConfig => {
  const result = parseConfig(overrides);
  if (!result.success) throw new Error(`expected valid: ${JSON.stringify(fromZodError(result.error))}`);
  return result.data;
};

/** `field:code` for every error, which is what callers and translations key off. */
export const codes = (overrides: Record<string, unknown>): string[] => {
  const result = parseConfig(overrides);
  if (result.success) throw new Error('expected invalid');
  return fromZodError(result.error).map((e) => `${e.field}:${e.code}`);
};
