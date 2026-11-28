/**
 * The whole template language: `{{name}}` and nothing else. No whitespace inside the
 * braces, no dotted paths, no logic. The name pattern is the same one allowed for
 * `inputSchema` property names, so every property can be referenced.
 */
export const PLACEHOLDER_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

const OPEN = '{{';
const CLOSE = '}}';
const NAME_AT_START = /^[A-Za-z_][A-Za-z0-9_]*/;

export type TemplateSegment =
  | { type: 'text'; value: string }
  | { type: 'placeholder'; name: string };

export type TemplateResult =
  | { ok: true; segments: TemplateSegment[] }
  | { ok: false; index: number };

/**
 * Splits a string into literal text and placeholders. Only `{{` is significant: a lone
 * `{`, `}` or `}}` is plain text, so JSON-looking literals and most prose pass untouched.
 * A `{{` that does not open a well-formed placeholder is an error rather than text,
 * because a typo like `{{ user_id }}` would otherwise be sent to the API verbatim.
 */
export function parseTemplate(text: string): TemplateResult {
  const segments: TemplateSegment[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const open = text.indexOf(OPEN, cursor);
    if (open === -1) break;

    const name = NAME_AT_START.exec(text.slice(open + OPEN.length))?.[0];
    const close = open + OPEN.length + (name?.length ?? 0);
    if (name === undefined || !text.startsWith(CLOSE, close)) return { ok: false, index: open };

    if (open > cursor) segments.push({ type: 'text', value: text.slice(cursor, open) });
    segments.push({ type: 'placeholder', name });
    cursor = close + CLOSE.length;
  }

  if (cursor < text.length) segments.push({ type: 'text', value: text.slice(cursor) });
  return { ok: true, segments };
}

/** For places where placeholders are not allowed at all, such as names and keys. */
export function containsPlaceholderSyntax(text: string): boolean {
  return text.includes(OPEN);
}

export function malformedPlaceholderMessage(text: string, index: number): string {
  return `Malformed placeholder at position ${index} in "${text}": expected {{name}} with letters, digits or underscores, no spaces`;
}
