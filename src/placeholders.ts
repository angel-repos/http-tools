import { failed, type Checked, type Path } from './issues.js';
import { isRecord } from './util.js';

/** A placeholder name, and also an `inputSchema` property name, so each can refer to the other. */
export const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const PLACEHOLDER = /\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g;

export type Segment = { type: 'text'; value: string } | { type: 'placeholder'; name: string };

/**
 * Splits a string into text and `{{name}}` placeholders. A `{{` left in the text is an
 * error, so a typo such as `{{ user_id }}` never reaches the API verbatim.
 */
export function parseTemplate(text: string): Checked<Segment[]> {
  const segments: Segment[] = [];
  let last = 0;

  for (const match of text.matchAll(PLACEHOLDER)) {
    if (match.index > last) segments.push({ type: 'text', value: text.slice(last, match.index) });
    segments.push({ type: 'placeholder', name: match[1] as string });
    last = match.index + match[0].length;
  }
  if (last < text.length) segments.push({ type: 'text', value: text.slice(last) });

  if (segments.some((segment) => segment.type === 'text' && segment.value.includes('{{'))) {
    return failed(
      [],
      'placeholder.malformed',
      `Malformed placeholder in "${text}": write {{name}} with letters, digits or underscores and no spaces`,
    );
  }
  return { ok: true, value: segments };
}

export interface PlaceholderRef {
  name: string;
  /** Where it sits in the config, e.g. `['body', 'value', 'fields', 'summary']`. */
  path: Path;
}

export interface PlaceholderSite extends PlaceholderRef {
  context: 'url' | 'query' | 'header' | 'body';
  /** The placeholder is the whole string: `"{{limit}}"`, not `"Bearer {{token}}"`. */
  whole: boolean;
  /** The parameter, header or body key holding it can be left out when the argument is missing. */
  omittable: boolean;
}

const entriesOf = (value: unknown) => (isRecord(value) ? Object.entries(value) : []);

/** Every placeholder in a config, with where it sits. Accepts any input and skips what it cannot read. */
export function findPlaceholders(config: unknown): PlaceholderSite[] {
  const sites: PlaceholderSite[] = [];

  const add = (text: unknown, path: Path, context: PlaceholderSite['context'], canOmit: boolean) => {
    if (typeof text !== 'string') return;
    const parsed = parseTemplate(text);
    if (!parsed.ok) return;
    const whole = parsed.value.length === 1;
    for (const segment of parsed.value) {
      if (segment.type === 'placeholder') sites.push({ name: segment.name, path, context, whole, omittable: canOmit && whole });
    }
  };

  // Only the direct values of an object can be dropped, as a key; array items and the body itself cannot.
  const walkJson = (value: unknown, path: Path, canOmit: boolean): void => {
    if (Array.isArray(value)) value.forEach((item, index) => walkJson(item, [...path, index], false));
    else if (isRecord(value)) for (const [key, item] of Object.entries(value)) walkJson(item, [...path, key], true);
    else add(value, path, 'body', canOmit);
  };

  if (!isRecord(config)) return sites;
  add(config.url, ['url'], 'url', false);
  for (const [key, value] of entriesOf(config.query)) add(value, ['query', key], 'query', true);
  for (const [name, value] of entriesOf(config.headers)) add(value, ['headers', name], 'header', true);
  if (isRecord(config.body)) walkJson(config.body.value, ['body', 'value'], false);
  return sites;
}

/** For a console: every placeholder while the admin is still typing. Never fails. */
export function listPlaceholders(config: unknown): PlaceholderRef[] {
  return findPlaceholders(config).map(({ name, path }) => ({ name, path }));
}
