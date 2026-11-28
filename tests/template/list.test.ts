import { describe, expect, it } from 'vitest';

import { listPlaceholders } from '@axium-lab/http-tools';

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
