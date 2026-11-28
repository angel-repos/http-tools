import { parseTemplate } from './placeholder.js';

export interface PlaceholderRef {
  name: string;
  /** Where it sits inside the config, e.g. `['body', 'value', 'fields', 'summary']`. */
  path: (string | number)[];
}

/** Which part of the request a placeholder ends up in; each one is encoded differently. */
export type PlaceholderContext = 'url' | 'query' | 'header' | 'body';

export interface PlaceholderSite extends PlaceholderRef {
  context: PlaceholderContext;
  /** The placeholder is the entire string, e.g. `"{{limit}}"` but not `"Bearer {{token}}"`. */
  whole: boolean;
  /**
   * Its enclosing element can be left out when the argument is missing: a query parameter,
   * a header, or a body property. Never true inside text, an array or the URL path.
   */
  omittable: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function collectFromString(
  text: string,
  site: Omit<PlaceholderSite, 'name' | 'whole' | 'omittable'>,
  canOmit: boolean,
  into: PlaceholderSite[],
): void {
  const result = parseTemplate(text);
  if (!result.ok) return;
  const whole = result.segments.length === 1;
  for (const segment of result.segments) {
    if (segment.type === 'placeholder') {
      into.push({ ...site, name: segment.name, whole, omittable: canOmit && whole });
    }
  }
}

/** `canOmit` is true only for the direct values of an object, which can be dropped as a key. */
function collectFromJson(value: unknown, path: (string | number)[], canOmit: boolean, into: PlaceholderSite[]): void {
  if (typeof value === 'string') return collectFromString(value, { path, context: 'body' }, canOmit, into);
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectFromJson(item, [...path, index], false, into));
    return;
  }
  if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) collectFromJson(item, [...path, key], true, into);
  }
}

function collectFromStringMap(
  map: unknown,
  path: (string | number)[],
  context: PlaceholderContext,
  into: PlaceholderSite[],
): void {
  if (!isRecord(map)) return;
  for (const [key, value] of Object.entries(map)) {
    if (typeof value === 'string') collectFromString(value, { path: [...path, key], context }, true, into);
  }
}

/**
 * Every placeholder in a config with where it sits and how it can be rendered. Tolerant of
 * any input, like `listPlaceholders`; validation reports what this skips.
 */
export function locatePlaceholders(config: unknown): PlaceholderSite[] {
  const found: PlaceholderSite[] = [];
  if (!isRecord(config)) return found;

  if (typeof config.url === 'string') collectFromString(config.url, { path: ['url'], context: 'url' }, false, found);
  collectFromStringMap(config.query, ['query'], 'query', found);
  collectFromStringMap(config.headers, ['headers'], 'header', found);
  if (isRecord(config.body) && 'value' in config.body) {
    // The body itself cannot be omitted: a whole-body placeholder must always have a value.
    collectFromJson(config.body.value, ['body', 'value'], false, found);
  }

  return found;
}

/**
 * Every placeholder in a config, in document order, one entry per occurrence.
 *
 * Meant for the console while the admin is still typing, so it accepts anything and never
 * fails: whatever is not where a placeholder can live, or is malformed, is skipped.
 * Validation is a separate concern and reports those.
 */
export function listPlaceholders(config: unknown): PlaceholderRef[] {
  return locatePlaceholders(config).map(({ name, path }) => ({ name, path }));
}
