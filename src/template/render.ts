import { isValidHeaderValue } from '../config/headers.js';
import { isDotSegment } from '../config/url.js';
import { issue } from '../errors.js';
import type { HttpToolIssue } from '../types/issue.js';
import { parseTemplate, type TemplateSegment } from './placeholder.js';

/** Argument values after validation and defaults; a missing key means "not sent". */
export type Values = Readonly<Record<string, unknown>>;

/**
 * Templates come from a parsed tool, so they are always well formed. Failing loudly here
 * means a tool that skipped `parseHttpTool`, which is a bug in the caller.
 */
function segmentsOf(template: string): TemplateSegment[] {
  const result = parseTemplate(template);
  if (!result.ok) throw new Error(`Malformed template "${template}": parse the tool with parseHttpTool first`);
  return result.segments;
}

/** Scalars only: where an array would land in text, `parseHttpTool` has already refused it. */
function toText(value: unknown): string {
  return typeof value === 'string' ? value : String(value);
}

/**
 * Fills a text template, encoding each value with `encode`. Returns `undefined` when an
 * argument has no value, which tells the caller to leave the whole element out.
 */
function fillText(segments: TemplateSegment[], values: Values, encode: (text: string) => string): string | undefined {
  let out = '';
  for (const segment of segments) {
    if (segment.type === 'text') {
      out += segment.value;
      continue;
    }
    const value = values[segment.name];
    if (value === undefined) return undefined;
    out += encode(toText(value));
  }
  return out;
}

/**
 * Renders the path one segment at a time. A value is encoded with `encodeURIComponent`, so
 * a `/` inside it stays inside its segment; what is left to check is a segment that comes
 * out empty or as a dot segment, which would change the endpoint or walk up the path.
 */
export function renderPath(template: string, values: Values, errors: HttpToolIssue[]): string {
  return template
    .split('/')
    .map((part) => {
      const segments = segmentsOf(part);
      const rendered = fillText(segments, values, encodeURIComponent) ?? '';
      const first = segments.find((segment) => segment.type === 'placeholder');
      if (first && (rendered === '' || isDotSegment(rendered))) {
        errors.push(
          issue([first.name], 'arguments.unsafe_path_segment', `Cannot be empty, "." or ".." where it is used in the URL path`),
        );
      }
      return rendered;
    })
    .join('/');
}

/**
 * Builds the query string by hand rather than with `URLSearchParams`, which writes spaces as
 * `+`. `%20` means a space to every server; `+` only does under form encoding, and some
 * APIs read it as a literal plus.
 */
export function renderQuery(query: Readonly<Record<string, string>>, values: Values): string {
  const pairs: string[] = [];
  const add = (key: string, value: string) => pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);

  for (const [key, template] of Object.entries(query)) {
    const segments = segmentsOf(template);
    const only = segments.length === 1 ? segments[0] : undefined;

    // A whole-value array becomes a repeated key: `ids=1&ids=2`.
    if (only?.type === 'placeholder' && Array.isArray(values[only.name])) {
      for (const item of values[only.name] as unknown[]) add(key, toText(item));
      continue;
    }

    const value = fillText(segments, values, (text) => text);
    if (value !== undefined) add(key, value);
  }

  return pairs.join('&');
}

/** Rendered values are checked one by one, so the error names the argument at fault. */
export function renderHeaders(
  headers: Readonly<Record<string, string>>,
  values: Values,
  errors: HttpToolIssue[],
): Record<string, string> {
  const out: Record<string, string> = {};

  for (const [name, template] of Object.entries(headers)) {
    const segments = segmentsOf(template);
    for (const segment of segments) {
      if (segment.type !== 'placeholder') continue;
      const value = values[segment.name];
      if (value !== undefined && !isValidHeaderValue(toText(value))) {
        errors.push(
          issue([segment.name], 'arguments.invalid_header_value', 'Used in a header, so it may only contain visible ASCII, spaces and tabs'),
        );
      }
    }
    const value = fillText(segments, values, (text) => text);
    if (value !== undefined) out[name] = value.trim();
  }

  return out;
}

/** Marks a JSON position whose argument has no value; its key or item is left out. */
const OMIT = Symbol('omit');

function fillJson(value: unknown, values: Values): unknown {
  if (typeof value === 'string') {
    const segments = segmentsOf(value);
    const only = segments.length === 1 ? segments[0] : undefined;
    // A whole-value placeholder keeps the argument's type: `"{{amount}}"` → `19.9`.
    if (only?.type === 'placeholder') return values[only.name] === undefined ? OMIT : values[only.name];
    return fillText(segments, values, (text) => text) ?? OMIT;
  }

  if (Array.isArray(value)) return value.map((item) => fillJson(item, values)).filter((item) => item !== OMIT);

  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const filled = fillJson(item, values);
      if (filled !== OMIT) out[key] = filled;
    }
    return out;
  }

  return value;
}

/**
 * The JSON body as text, or `undefined` when the body is a single placeholder with no value.
 * Values are placed into the structure and the result is serialized once, so an argument
 * can never close a string or add a key.
 */
export function renderJsonBody(template: unknown, values: Values): string | undefined {
  const filled = fillJson(template, values);
  return filled === OMIT ? undefined : JSON.stringify(filled);
}
