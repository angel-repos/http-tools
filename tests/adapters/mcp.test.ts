import { describe, expect, it } from 'vitest';

import { ERROR_BODY_MAX_CHARS, toCallToolResult, type ExecutionResult, type HttpToolResponse } from '@axium-lab/http-tools';

const response = (overrides: Partial<HttpToolResponse>): ExecutionResult => ({
  ok: true,
  response: {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: '',
    bytes: 0,
    durationMs: 12,
    url: 'https://api.example.com/x',
    ...overrides,
  },
});

const text = (execution: ExecutionResult) => toCallToolResult(execution).content[0]?.text;

describe('toCallToolResult — successful responses', () => {
  it('passes the body through as sent, without reformatting', () => {
    expect(toCallToolResult(response({ status: 201, body: '{"key":"OPS-512"}', bytes: 17 }))).toEqual({
      content: [{ type: 'text', text: '{"key":"OPS-512"}' }],
      isError: false,
    });
  });

  it('never adds structuredContent', () => {
    expect('structuredContent' in toCallToolResult(response({ body: '{"a":1}' }))).toBe(false);
  });

  it('says so when there is no content, instead of an empty text', () => {
    expect(toCallToolResult(response({ status: 204, headers: {} }))).toEqual({
      content: [{ type: 'text', text: 'Request succeeded with status 204 and no content.' }],
      isError: false,
    });
  });

  it('treats a 3xx that was not followed as a success', () => {
    expect(toCallToolResult(response({ status: 304, headers: {} })).isError).toBe(false);
  });

  it('accepts every textual content type', () => {
    for (const type of [
      'application/json; charset=utf-8',
      'application/problem+json',
      'application/atom+xml',
      'application/xml',
      'text/plain',
      'text/html',
      'text/csv',
      'application/x-ndjson',
      'APPLICATION/JSON',
    ]) {
      expect(toCallToolResult(response({ headers: { 'content-type': type }, body: 'x' })).isError).toBe(false);
    }
  });

  it('treats a missing content-type as text', () => {
    expect(toCallToolResult(response({ headers: {}, body: '{"a":1}' }))).toEqual({
      content: [{ type: 'text', text: '{"a":1}' }],
      isError: false,
    });
  });
});

describe('toCallToolResult — binary content', () => {
  it('refuses to pass binary content to the model, naming its type and size', () => {
    expect(
      toCallToolResult(response({ headers: { 'content-type': 'application/pdf' }, body: '%PDF-1.7…', bytes: 52_000 })),
    ).toEqual({
      content: [{ type: 'text', text: 'The API returned binary content (application/pdf, 51 KB), which this tool cannot pass on.' }],
      isError: true,
    });
  });

  it('refuses images and octet streams too', () => {
    for (const type of ['image/png', 'application/octet-stream', 'application/zip']) {
      expect(toCallToolResult(response({ headers: { 'content-type': type }, bytes: 10 })).isError).toBe(true);
    }
  });

  it('keeps the status line when a binary body comes with an error status', () => {
    expect(text(response({ status: 502, headers: { 'content-type': 'image/png' }, bytes: 2048 }))).toBe(
      'HTTP 502 Bad Gateway\nThe API returned binary content (image/png, 2 KB), which this tool cannot pass on.',
    );
  });
});

describe('toCallToolResult — error statuses', () => {
  it('shows the status and the body, so the model can read why', () => {
    expect(
      toCallToolResult(response({ status: 400, body: '{"errors":{"project":"valid project is required"}}' })),
    ).toEqual({
      content: [{ type: 'text', text: 'HTTP 400 Bad Request\n{"errors":{"project":"valid project is required"}}' }],
      isError: true,
    });
  });

  it('shows the number alone for an uncommon status', () => {
    expect(text(response({ status: 418, body: 'teapot' }))).toBe('HTTP 418\nteapot');
  });

  it('shows only the status line when the body is empty', () => {
    expect(text(response({ status: 404 }))).toBe('HTTP 404 Not Found');
  });

  it('cuts a long body and marks the cut', () => {
    const page = `<html>${'x'.repeat(10_000)}</html>`;
    const shown = text(response({ status: 500, headers: { 'content-type': 'text/html' }, body: page })) ?? '';
    expect(shown.startsWith('HTTP 500 Internal Server Error\n<html>xxx')).toBe(true);
    expect(shown.endsWith('…[truncated]')).toBe(true);
    expect(shown.length).toBe('HTTP 500 Internal Server Error\n'.length + ERROR_BODY_MAX_CHARS + '…[truncated]'.length);
  });

  it('cuts by characters, never splitting an emoji', () => {
    const body = '👍'.repeat(ERROR_BODY_MAX_CHARS + 1);
    const shown = text(response({ status: 500, body })) ?? '';
    expect(shown).toBe(`HTTP 500 Internal Server Error\n${'👍'.repeat(ERROR_BODY_MAX_CHARS)}…[truncated]`);
  });

  it('does not cut the body of a successful response', () => {
    const body = 'x'.repeat(ERROR_BODY_MAX_CHARS * 2);
    expect(text(response({ body }))).toBe(body);
  });
});

describe('toCallToolResult — failures', () => {
  it('lists every invalid argument with its field, so the model can fix the call', () => {
    expect(
      toCallToolResult({
        ok: false,
        error: {
          code: 'invalid_arguments',
          message: 'The arguments do not match the tool input schema',
          issues: [
            { path: ['summary'], field: 'summary', code: 'arguments.invalid_type', message: 'Expected string, received integer' },
            { path: ['currency'], field: 'currency', code: 'arguments.unknown_property', message: '"currency" is not an argument of this tool' },
          ],
        },
      }),
    ).toEqual({
      content: [
        {
          type: 'text',
          text: 'Invalid arguments:\n- summary: Expected string, received integer\n- currency: "currency" is not an argument of this tool',
        },
      ],
      isError: true,
    });
  });

  it('never shows the detailed message, which can name internal addresses', () => {
    const cases = [
      ['url_rejected', 'Destination not approved: http://10.0.0.5/admin', 'The destination is not allowed.'],
      ['network', 'fetch failed: connect ECONNREFUSED 10.0.0.5:443', 'The API could not be reached.'],
      ['timeout', 'No complete response after 30000 ms', 'The API did not respond in time.'],
      ['aborted', 'The request was cancelled', 'The call was cancelled.'],
      ['too_large', 'Response exceeded 10485760 bytes', 'The API response was too large.'],
      ['too_many_redirects', 'More than 5 redirects', 'The API redirected too many times.'],
    ] as const;

    for (const [code, message, expected] of cases) {
      expect(toCallToolResult({ ok: false, error: { code, message } })).toEqual({
        content: [{ type: 'text', text: expected }],
        isError: true,
      });
    }
  });
});
