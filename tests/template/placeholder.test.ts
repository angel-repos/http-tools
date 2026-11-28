import { describe, expect, it } from 'vitest';

import { parseTemplate } from '../../src/template/placeholder.js';

const segments = (text: string) => {
  const result = parseTemplate(text);
  if (!result.ok) throw new Error(`expected valid, failed at ${result.index}`);
  return result.segments;
};

const failsAt = (text: string) => {
  const result = parseTemplate(text);
  if (result.ok) throw new Error('expected malformed');
  return result.index;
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
});

describe('parseTemplate — malformed', () => {
  it('rejects whitespace inside the braces', () => {
    expect(failsAt('id={{ user_id }}')).toBe(3);
  });

  it('rejects a name starting with a digit', () => {
    expect(failsAt('{{1st}}')).toBe(0);
  });

  it('rejects dotted paths', () => {
    expect(failsAt('{{user.id}}')).toBe(0);
  });

  it('rejects an unclosed placeholder', () => {
    expect(failsAt('{{user_id}')).toBe(0);
  });

  it('rejects an empty placeholder', () => {
    expect(failsAt('{{}}')).toBe(0);
  });

  it('rejects triple braces', () => {
    expect(failsAt('{{{id}}}')).toBe(0);
  });

  it('reports the first malformed one after valid ones', () => {
    expect(failsAt('{{a}}/{{b-c}}')).toBe(6);
  });
});
