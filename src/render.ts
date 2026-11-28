import { validateArguments } from './arguments.js';
import type { HttpMethod } from './definition/config.js';
import { isValidHeaderValue } from './definition/headers.js';
import type { HttpTool } from './definition/parse.js';
import { isDotSegment } from './definition/url.js';
import { issue, type Checked, type HttpToolIssue } from './issues.js';
import { parseTemplate, type Segment } from './placeholders.js';

/** A request ready to send: no placeholders left, every value encoded for where it sits. */
export interface RenderedRequest {
  method: HttpMethod;
  url: string;
  /** Lower-case names; `content-type` is added when there is a body. */
  headers: Record<string, string>;
  body?: string;
}

export type RenderResult = Checked<RenderedRequest>;

/** Validated arguments; a missing key means the argument was not sent. */
type Values = Readonly<Record<string, unknown>>;

/** Marks a JSON position whose argument was not sent: its key or item is left out. */
const OMIT = Symbol('omit');

/** Templates in a parsed tool are always well formed; a broken one means it skipped `parseHttpTool`. */
function segmentsOf(template: string): Segment[] {
  const parsed = parseTemplate(template);
  if (!parsed.ok) throw new Error(`Malformed template "${template}": parse the tool with parseHttpTool first`);
  return parsed.value;
}

/** Scalars only: `parseHttpTool` already refused arrays inside text. */
const toText = (value: unknown): string => String(value);

/** Fills a text template, or returns `undefined` when an argument was not sent. */
function fillText(segments: Segment[], values: Values, encode = (text: string) => text): string | undefined {
  let out = '';
  for (const segment of segments) {
    if (segment.type === 'text') out += segment.value;
    else if (values[segment.name] === undefined) return undefined;
    else out += encode(toText(values[segment.name]));
  }
  return out;
}

/**
 * One segment at a time: each value is URL-encoded inside its own segment, and a segment
 * that comes out empty, `.` or `..` is refused, since it would change the endpoint.
 */
function renderPath(template: string, values: Values, errors: HttpToolIssue[]): string {
  return template
    .split('/')
    .map((part) => {
      const segments = segmentsOf(part);
      const rendered = fillText(segments, values, encodeURIComponent) ?? '';
      const first = segments.find((segment) => segment.type === 'placeholder');
      if (first && (rendered === '' || isDotSegment(rendered))) {
        errors.push(issue([first.name], 'arguments.unsafe_path_segment', 'Cannot be empty, "." or ".." where it is used in the URL path'));
      }
      return rendered;
    })
    .join('/');
}

/** By hand, not with `URLSearchParams`, which writes spaces as `+`; some APIs read that as a plus. */
function renderQuery(query: Readonly<Record<string, string>>, values: Values): string {
  const pairs: string[] = [];
  const add = (key: string, value: string) => pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);

  for (const [key, template] of Object.entries(query)) {
    const segments = segmentsOf(template);
    const only = segments.length === 1 ? segments[0] : undefined;
    const whole = only?.type === 'placeholder' ? values[only.name] : undefined;

    if (Array.isArray(whole)) whole.forEach((item) => add(key, toText(item))); // ids=1&ids=2
    else {
      const value = fillText(segments, values);
      if (value !== undefined) add(key, value);
    }
  }
  return pairs.join('&');
}

function renderHeaders(headers: Readonly<Record<string, string>>, values: Values, errors: HttpToolIssue[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, template] of Object.entries(headers)) {
    const segments = segmentsOf(template);
    for (const segment of segments) {
      if (segment.type !== 'placeholder') continue;
      const value = values[segment.name];
      if (value !== undefined && !isValidHeaderValue(toText(value))) {
        errors.push(issue([segment.name], 'arguments.invalid_header_value', 'Used in a header, so it may only contain visible ASCII, spaces and tabs'));
      }
    }
    const value = fillText(segments, values);
    if (value !== undefined) out[name] = value.trim();
  }
  return out;
}

function fillJson(value: unknown, values: Values): unknown {
  if (typeof value === 'string') {
    const segments = segmentsOf(value);
    const only = segments.length === 1 ? segments[0] : undefined;
    // A whole-value placeholder keeps the argument's type: "{{amount}}" becomes 19.9.
    if (only?.type === 'placeholder') return values[only.name] ?? OMIT;
    return fillText(segments, values) ?? OMIT;
  }
  if (Array.isArray(value)) return value.map((item) => fillJson(item, values)).filter((item) => item !== OMIT);
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).map(([key, item]) => [key, fillJson(item, values)] as const);
    return Object.fromEntries(entries.filter(([, item]) => item !== OMIT));
  }
  return value;
}

/**
 * Turns a tool and the AI's arguments into the exact request that would be sent, without
 * sending it. Arguments are validated first. Expects a tool from `parseHttpTool`.
 */
export function renderRequest(tool: HttpTool, args: unknown): RenderResult {
  const validated = validateArguments(tool, args);
  if (!validated.ok) return validated;

  const values = validated.value;
  const { method, url, query, headers, body } = tool.config;
  const errors: HttpToolIssue[] = [];

  // The origin has no placeholders (parseHttpTool refuses them), so it is copied as is.
  const pathStart = url.indexOf('/', url.indexOf('://') + 3);
  const queryString = renderQuery(query, values);
  const renderedUrl =
    url.slice(0, pathStart) + renderPath(url.slice(pathStart), values, errors) + (queryString ? `?${queryString}` : '');

  const renderedHeaders = renderHeaders(headers, values, errors);
  const filledBody = body === undefined ? OMIT : fillJson(body.value, values);
  if (errors.length > 0) return { ok: false, errors };

  const request: RenderedRequest = { method, url: renderedUrl, headers: renderedHeaders };
  if (filledBody !== OMIT) {
    // Values went into the structure, which is serialized once: no argument can close a string.
    request.body = JSON.stringify(filledBody);
    renderedHeaders['content-type'] ??= 'application/json';
  }
  return { ok: true, value: request };
}
