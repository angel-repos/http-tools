import { afterEach, describe, expect, it, vi } from 'vitest';

import { assertHttpTool, executeHttpTool, MAX_REDIRECTS } from '@axium-lab/http-tools';

type Call = { url: string; method: string; headers: Record<string, string>; body: string | undefined };
type Handler = (call: Call, init: RequestInit) => Response | Promise<Response>;

/** Replaces the global fetch with `handler` and records every call it receives. */
function stubFetch(handler: Handler): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const call: Call = {
      url: input,
      method: init.method ?? 'GET',
      headers: { ...(init.headers as Record<string, string>) },
      body: init.body as string | undefined,
    };
    calls.push(call);
    return handler(call, init);
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const json = (value: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' }, ...init });

const redirect = (status: number, location: string) => new Response(null, { status, headers: { location } });

/** Never answers; only the abort signal ends it, as a stalled server would. */
const hang: Handler = (_call, init) =>
  new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(init.signal?.reason)));

const jira = assertHttpTool({
  inputSchema: {
    type: 'object',
    properties: { summary: { type: 'string' } },
    required: ['summary'],
  },
  config: {
    method: 'POST',
    url: 'https://acme.atlassian.net/rest/api/3/issue',
    headers: { Accept: 'application/json', 'X-Source': 'axium' },
    body: { type: 'json', value: { fields: { project: { key: 'OPS' }, summary: '{{summary}}' } } },
  },
});

const args = { summary: 'DB down' };

describe('executeHttpTool — success', () => {
  it('sends the rendered request and returns the response', async () => {
    const calls = stubFetch(() => json({ key: 'OPS-512' }, { status: 201 }));
    const result = await executeHttpTool(jira, args);

    expect(calls).toEqual([
      {
        url: 'https://acme.atlassian.net/rest/api/3/issue',
        method: 'POST',
        headers: { accept: 'application/json', 'x-source': 'axium', 'content-type': 'application/json' },
        body: '{"fields":{"project":{"key":"OPS"},"summary":"DB down"}}',
      },
    ]);
    expect(result.ok && result.response).toMatchObject({
      status: 201,
      headers: { 'content-type': 'application/json' },
      body: '{"key":"OPS-512"}',
      bytes: 17,
      url: 'https://acme.atlassian.net/rest/api/3/issue',
    });
  });

  it('returns 4xx and 5xx as responses: the call itself worked', async () => {
    stubFetch(() => json({ errors: { project: 'valid project is required' } }, { status: 400 }));
    const result = await executeHttpTool(jira, args);
    expect(result.ok && result.response.status).toBe(400);
  });

  it('decodes the body as UTF-8 and counts bytes, not characters', async () => {
    stubFetch(() => new Response('España ✓'));
    const result = await executeHttpTool(jira, args);
    expect(result.ok && [result.response.body, result.response.bytes]).toEqual(['España ✓', 11]);
  });

  it('decodes with the charset the response declares', async () => {
    // "España" in ISO-8859-1: the ñ is the single byte 0xF1, which is not valid UTF-8.
    const latin1 = new Uint8Array([0x45, 0x73, 0x70, 0x61, 0xf1, 0x61]);
    stubFetch(() => new Response(latin1, { headers: { 'content-type': 'text/plain; charset=ISO-8859-1' } }));
    const result = await executeHttpTool(jira, args);
    expect(result.ok && result.response.body).toBe('España');
  });

  it('falls back to UTF-8 for an unknown charset', async () => {
    stubFetch(() => new Response('España', { headers: { 'content-type': 'text/plain; charset=made-up' } }));
    const result = await executeHttpTool(jira, args);
    expect(result.ok && result.response.body).toBe('España');
  });

  it('handles a response without a body', async () => {
    stubFetch(() => new Response(null, { status: 204 }));
    const result = await executeHttpTool(jira, args);
    expect(result.ok && [result.response.status, result.response.body, result.response.bytes]).toEqual([204, '', 0]);
  });
});

describe('executeHttpTool — headers', () => {
  it('adds caller headers, and they win over the config', async () => {
    const calls = stubFetch(() => json({}));
    await executeHttpTool(jira, args, { headers: { Authorization: 'Basic abc', 'X-Source': 'caller' } });
    expect(calls[0]?.headers).toEqual({
      accept: 'application/json',
      'x-source': 'caller',
      'content-type': 'application/json',
      authorization: 'Basic abc',
    });
  });
});

describe('executeHttpTool — invalid arguments', () => {
  it('returns the validation issues and never calls fetch', async () => {
    const calls = stubFetch(() => json({}));
    const result = await executeHttpTool(jira, { summary: 5 });
    expect(calls).toEqual([]);
    expect(result).toEqual({
      ok: false,
      error: {
        code: 'invalid_arguments',
        message: 'The arguments do not match the tool input schema',
        issues: [{ path: ['summary'], field: 'summary', code: 'arguments.invalid_type', message: 'Expected string, received integer' }],
      },
    });
  });
});

describe('executeHttpTool — approveUrl', () => {
  it('receives the URL before anything is sent', async () => {
    const calls = stubFetch(() => json({}));
    const seen: string[] = [];
    await executeHttpTool(jira, args, { approveUrl: (url) => (seen.push(url.href), true) });
    expect(seen).toEqual(['https://acme.atlassian.net/rest/api/3/issue']);
    expect(calls).toHaveLength(1);
  });

  it('stops the request when it says no', async () => {
    const calls = stubFetch(() => json({}));
    const result = await executeHttpTool(jira, args, { approveUrl: async () => false });
    expect(calls).toEqual([]);
    expect(!result.ok && result.error.code).toBe('url_rejected');
  });

  it('fails closed when it throws', async () => {
    const calls = stubFetch(() => json({}));
    const result = await executeHttpTool(jira, args, {
      approveUrl: () => {
        throw new Error('DNS lookup failed');
      },
    });
    expect(calls).toEqual([]);
    expect(!result.ok && result.error).toEqual({
      code: 'url_rejected',
      message: 'Destination check failed for https://acme.atlassian.net/rest/api/3/issue: DNS lookup failed',
    });
  });
});

describe('executeHttpTool — redirects', () => {
  it('follows a redirect and checks the new URL', async () => {
    const calls = stubFetch((call) =>
      call.url.endsWith('/issue') ? redirect(307, '/rest/api/3/issue-v2') : json({ key: 'OPS-1' }),
    );
    const seen: string[] = [];
    const result = await executeHttpTool(jira, args, { approveUrl: (url) => (seen.push(url.pathname), true) });

    expect(seen).toEqual(['/rest/api/3/issue', '/rest/api/3/issue-v2']);
    expect(calls.map((c) => c.url)).toEqual([
      'https://acme.atlassian.net/rest/api/3/issue',
      'https://acme.atlassian.net/rest/api/3/issue-v2',
    ]);
    expect(result.ok && result.response.url).toBe('https://acme.atlassian.net/rest/api/3/issue-v2');
  });

  it('stops at a redirect to a destination that is not approved', async () => {
    const calls = stubFetch(() => redirect(302, 'http://10.0.0.5/admin'));
    const result = await executeHttpTool(jira, args, { approveUrl: (url) => url.hostname !== '10.0.0.5' });
    expect(calls).toHaveLength(1);
    expect(!result.ok && result.error).toEqual({
      code: 'url_rejected',
      message: 'Destination not approved: http://10.0.0.5/admin',
    });
  });

  it('keeps method and body on 307 and 308', async () => {
    const calls = stubFetch((call) => (call.url.endsWith('/issue') ? redirect(308, '/moved') : json({})));
    await executeHttpTool(jira, args);
    expect(calls[1]).toMatchObject({ method: 'POST', body: calls[0]?.body });
    expect(calls[1]?.headers['content-type']).toBe('application/json');
  });

  it('turns POST into a body-less GET on 303, 302 and 301', async () => {
    for (const status of [303, 302, 301]) {
      const calls = stubFetch((call) => (call.url.endsWith('/issue') ? redirect(status, '/result') : json({})));
      await executeHttpTool(jira, args);
      expect(calls[1]).toMatchObject({ method: 'GET', body: undefined });
      expect(calls[1]?.headers).toEqual({ accept: 'application/json', 'x-source': 'axium' });
    }
  });

  it('drops caller headers for good once a redirect leaves the origin', async () => {
    const calls = stubFetch((call) => {
      if (call.url.startsWith('https://acme.atlassian.net/rest')) return redirect(307, 'https://cdn.example.com/x');
      if (call.url.startsWith('https://cdn.example.com')) return redirect(307, 'https://acme.atlassian.net/back');
      return json({});
    });
    await executeHttpTool(jira, args, { headers: { authorization: 'Basic secret' } });

    expect(calls.map((c) => [c.url, c.headers.authorization])).toEqual([
      ['https://acme.atlassian.net/rest/api/3/issue', 'Basic secret'],
      ['https://cdn.example.com/x', undefined],
      ['https://acme.atlassian.net/back', undefined],
    ]);
    // Config headers belong to the tool, not to a credential, and travel on.
    expect(calls[1]?.headers['x-source']).toBe('axium');
  });

  it(`gives up after ${MAX_REDIRECTS} redirects`, async () => {
    const calls = stubFetch(() => redirect(302, '/again'));
    const result = await executeHttpTool(jira, args);
    expect(calls).toHaveLength(MAX_REDIRECTS + 1);
    expect(!result.ok && result.error.code).toBe('too_many_redirects');
  });

  it('refuses a redirect to a scheme other than http and https', async () => {
    stubFetch(() => redirect(302, 'file:///etc/passwd'));
    const result = await executeHttpTool(jira, args);
    expect(!result.ok && result.error.code).toBe('url_rejected');
  });

  it('returns a 3xx without location as a normal response', async () => {
    stubFetch(() => new Response(null, { status: 304 }));
    const result = await executeHttpTool(jira, args);
    expect(result.ok && result.response.status).toBe(304);
  });
});

describe('executeHttpTool — size cap', () => {
  it('rejects a declared content-length above the cap without reading', async () => {
    stubFetch(() => new Response('x'.repeat(100), { headers: { 'content-length': '100' } }));
    const result = await executeHttpTool(jira, args, { maxResponseBytes: 50 });
    expect(!result.ok && result.error).toEqual({ code: 'too_large', message: 'Response exceeded 50 bytes' });
  });

  it('stops reading an endless stream once it crosses the cap', async () => {
    let pulled = 0;
    stubFetch(
      () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              pulled += 1;
              controller.enqueue(new Uint8Array(1024));
            },
          }),
        ),
    );
    const result = await executeHttpTool(jira, args, { maxResponseBytes: 4096 });
    expect(!result.ok && result.error.code).toBe('too_large');
    expect(pulled).toBeLessThan(10);
  });

  it('accepts a body exactly at the cap', async () => {
    stubFetch(() => new Response('x'.repeat(50)));
    const result = await executeHttpTool(jira, args, { maxResponseBytes: 50 });
    expect(result.ok && result.response.bytes).toBe(50);
  });
});

describe('executeHttpTool — time and cancellation', () => {
  it('times out a server that never answers', async () => {
    stubFetch(hang);
    const result = await executeHttpTool(jira, args, { timeoutMs: 50 });
    expect(!result.ok && result.error).toEqual({ code: 'timeout', message: 'No complete response after 50 ms' });
  });

  it('times out a body that stalls half-way', async () => {
    stubFetch(
      (_call, init) =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"partial":'));
              init.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
            },
          }),
        ),
    );
    const result = await executeHttpTool(jira, args, { timeoutMs: 50 });
    expect(!result.ok && result.error.code).toBe('timeout');
  });

  it('reports a cancellation from the caller as aborted, not as a timeout', async () => {
    stubFetch(hang);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const result = await executeHttpTool(jira, args, { signal: controller.signal, timeoutMs: 5_000 });
    expect(!result.ok && result.error).toEqual({ code: 'aborted', message: 'The request was cancelled' });
  });

  it('does not even start when the caller already cancelled', async () => {
    const calls = stubFetch(() => json({}));
    const result = await executeHttpTool(jira, args, { signal: AbortSignal.abort() });
    expect(calls).toEqual([]);
    expect(!result.ok && result.error.code).toBe('aborted');
  });
});

describe('executeHttpTool — network errors', () => {
  it('reports the cause, which is where Node puts the useful part', async () => {
    stubFetch(() => {
      throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 127.0.0.1:443') });
    });
    const result = await executeHttpTool(jira, args);
    expect(!result.ok && result.error).toEqual({
      code: 'network',
      message: 'fetch failed: connect ECONNREFUSED 127.0.0.1:443',
    });
  });

  it('reports a redirect it cannot see instead of following it blindly', async () => {
    stubFetch(() => ({ type: 'opaqueredirect', status: 0, headers: new Headers() }) as Response);
    const result = await executeHttpTool(jira, args);
    expect(!result.ok && result.error.code).toBe('network');
  });
});
