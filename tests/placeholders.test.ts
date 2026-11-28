import { describe, expect, it } from 'vitest';

import { listPlaceholders } from '@axium-lab/http-tools';

import { parseTemplate } from '../src/placeholders.js';

const segments = (text: string) => {
  const result = parseTemplate(text);
  if (!result.ok) throw new Error(`expected valid: ${JSON.stringify(result.errors)}`);
  return result.value;
};

const isMalformed = (text: string) => {
  const result = parseTemplate(text);
  return !result.ok && result.errors[0]?.code === 'placeholder.malformed';
};

describe('parseTemplate — well formed', () => {
  it('returns no segments for an empty string', () => {
    expect(segments('')).toEqual([]);
  });

  it('keeps plain text as a single segment', () => {
    expect(segments('application/json')).toEqual([{ type: 'text', value: 'application/json' }]);
  });

  it('reads a placeholder that is the whole string', () => {
    expect(segments('{{user_id}}')).toEqual([{ type: 'placeholder', name: 'user_id' }]);
  });

  it('splits text and placeholders in order', () => {
    expect(segments('Bearer {{token}} for {{_tenant2}}')).toEqual([
      { type: 'text', value: 'Bearer ' },
      { type: 'placeholder', name: 'token' },
      { type: 'text', value: ' for ' },
      { type: 'placeholder', name: '_tenant2' },
    ]);
  });

  it('reads adjacent placeholders', () => {
    expect(segments('{{a}}{{b}}')).toEqual([
      { type: 'placeholder', name: 'a' },
      { type: 'placeholder', name: 'b' },
    ]);
  });

  it('treats single braces and a lone }} as text', () => {
    expect(segments('{"a": 1} }}')).toEqual([{ type: 'text', value: '{"a": 1} }}' }]);
  });

  it('treats a single brace around a placeholder as text', () => {
    expect(segments('{{{id}}}')).toEqual([
      { type: 'text', value: '{' },
      { type: 'placeholder', name: 'id' },
      { type: 'text', value: '}' },
    ]);
  });
});

describe('parseTemplate — malformed', () => {
  it('rejects whitespace inside the braces', () => {
    expect(isMalformed('id={{ user_id }}')).toBe(true);
  });

  it('rejects a name starting with a digit', () => {
    expect(isMalformed('{{1st}}')).toBe(true);
  });

  it('rejects dotted paths', () => {
    expect(isMalformed('{{user.id}}')).toBe(true);
  });

  it('rejects an unclosed placeholder', () => {
    expect(isMalformed('{{user_id}')).toBe(true);
  });

  it('rejects an empty placeholder', () => {
    expect(isMalformed('{{}}')).toBe(true);
  });

  it('rejects a malformed one after valid ones', () => {
    expect(isMalformed('{{a}}/{{b-c}}')).toBe(true);
  });
});

describe('listPlaceholders', () => {
  it('lists every placeholder in document order with its path', () => {
    expect(
      listPlaceholders({
        method: 'POST',
        url: 'https://acme.atlassian.net/rest/api/3/project/{{project}}/issue',
        query: { notify: '{{notify}}', fields: 'id,key' },
        headers: { 'X-Tenant': 'acme-{{tenant}}' },
        body: {
          type: 'json',
          value: { fields: { summary: '{{summary}}', labels: ['axium', '{{label}}'] } },
        },
      }),
    ).toEqual([
      { name: 'project', path: ['url'] },
      { name: 'notify', path: ['query', 'notify'] },
      { name: 'tenant', path: ['headers', 'X-Tenant'] },
      { name: 'summary', path: ['body', 'value', 'fields', 'summary'] },
      { name: 'label', path: ['body', 'value', 'fields', 'labels', 1] },
    ]);
  });

  it('lists repeated placeholders once per occurrence', () => {
    expect(listPlaceholders({ url: 'https://x.com/{{id}}/{{id}}' })).toEqual([
      { name: 'id', path: ['url'] },
      { name: 'id', path: ['url'] },
    ]);
  });

  it('never fails on a half-written config', () => {
    expect(listPlaceholders(null)).toEqual([]);
    expect(listPlaceholders('nope')).toEqual([]);
    expect(listPlaceholders({ url: 42, query: 'x', headers: [], body: { type: 'json' } })).toEqual([]);
  });

  it('skips malformed strings instead of throwing', () => {
    expect(listPlaceholders({ url: 'https://x.com/{{ id }}', query: { q: '{{q}}' } })).toEqual([
      { name: 'q', path: ['query', 'q'] },
    ]);
  });
});
