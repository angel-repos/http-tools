import { parseTemplate } from './placeholder.js';

export interface PlaceholderRef {
  name: string;
  /** Where it sits inside the config, e.g. `['body', 'value', 'fields', 'summary']`. */
  path: (string | number)[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function collectFromString(text: string, path: (string | number)[], into: PlaceholderRef[]): void {
  const result = parseTemplate(text);
  if (!result.ok) return;
  for (const segment of result.segments) {
    if (segment.type === 'placeholder') into.push({ name: segment.name, path });
  }
}

function collectFromJson(value: unknown, path: (string | number)[], into: PlaceholderRef[]): void {
  if (typeof value === 'string') return collectFromString(value, path, into);
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectFromJson(item, [...path, index], into));
    return;
  }
  if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) collectFromJson(item, [...path, key], into);
  }
}

function collectFromStringMap(map: unknown, path: (string | number)[], into: PlaceholderRef[]): void {
  if (!isRecord(map)) return;
  for (const [key, value] of Object.entries(map)) {
    if (typeof value === 'string') collectFromString(value, [...path, key], into);
  }
}

/**
 * Every placeholder in a config, in document order, one entry per occurrence.
 *
 * Meant for the console while the admin is still typing, so it accepts anything and never
 * fails: whatever is not where a placeholder can live, or is malformed, is skipped.
 * Validation is a separate concern and reports those.
 */
export function listPlaceholders(config: unknown): PlaceholderRef[] {
  const found: PlaceholderRef[] = [];
  if (!isRecord(config)) return found;

  if (typeof config.url === 'string') collectFromString(config.url, ['url'], found);
  collectFromStringMap(config.query, ['query'], found);
  collectFromStringMap(config.headers, ['headers'], found);
  if (isRecord(config.body) && 'value' in config.body) {
    collectFromJson(config.body.value, ['body', 'value'], found);
  }

  return found;
}
