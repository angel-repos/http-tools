/**
 * The same paths as execute.test.ts, against a real local server and the runtime's own
 * fetch. They check what a stubbed fetch cannot prove: that `redirect: 'manual'` exposes
 * the real 3xx, that decompression is counted after the fact, and that time and size limits
 * cut a real socket. `bun run test:bun` runs them on Bun as well.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { assertHttpTool, executeHttpTool } from '@axium-lab/http-tools';

let main: Server;
let other: Server;
let base = '';
let otherBase = '';

async function readRequestBody(request: IncomingMessage): Promise<string> {
  let body = '';
  for await (const chunk of request) body += chunk;
  return body;
}

async function echo(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const body = await readRequestBody(request);
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify({ method: request.method, headers: request.headers, body }));
}

function routes(request: IncomingMessage, response: ServerResponse): void {
  switch (request.url) {
    case '/echo':
      void echo(request, response);
      return;
    case '/redirect-302':
      response.writeHead(302, { location: '/echo' }).end();
      return;
    case '/redirect-307':
      response.writeHead(307, { location: '/echo' }).end();
      return;
    case '/redirect-other-origin':
      response.writeHead(307, { location: `${otherBase}/echo` }).end();
      return;
    case '/slow':
      return; // Never answers.
    case '/slow-body':
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"partial":');
      return; // Never finishes.
    case '/gzip': {
      const zipped = gzipSync(JSON.stringify({ text: 'a'.repeat(1000) }));
      response.writeHead(200, { 'content-encoding': 'gzip', 'content-length': zipped.length }).end(zipped);
      return;
    }
    case '/gzip-bomb': {
      // 2 MB of zeros compresses to about 2 KB: content-length says it is tiny.
      const zipped = gzipSync(Buffer.alloc(2 * 1024 * 1024));
      response.writeHead(200, { 'content-encoding': 'gzip', 'content-length': zipped.length }).end(zipped);
      return;
    }
    case '/endless': {
      response.writeHead(200);
      const chunk = Buffer.alloc(64 * 1024, 'x');
      const timer = setInterval(() => response.write(chunk), 1);
      response.on('close', () => clearInterval(timer));
      return;
    }
    default:
      response.writeHead(404).end();
  }
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeAll(async () => {
  main = createServer(routes);
  other = createServer(routes);
  base = await listen(main);
  otherBase = await listen(other);
});

afterAll(() => {
  for (const server of [main, other]) {
    server.closeAllConnections();
    server.close();
  }
});

/** A tool with no arguments that calls `route` on the local server. */
const toolFor = (route: string, method = 'GET', body?: unknown) =>
  assertHttpTool({
    inputSchema: { type: 'object' },
    config: { method, url: `${base}${route}`, ...(body === undefined ? {} : { body: { type: 'json', value: body } }) },
  });

const parsedBody = (result: Awaited<ReturnType<typeof executeHttpTool>>) => {
  if (!result.ok) throw new Error(`expected ok: ${JSON.stringify(result.error)}`);
  return JSON.parse(result.response.body);
};

describe('real fetch — requests and redirects', () => {
  it('sends method, headers and body as rendered', async () => {
    const result = await executeHttpTool(toolFor('/echo', 'POST', { a: 1 }), {}, { headers: { authorization: 'Bearer t' } });
    expect(parsedBody(result)).toMatchObject({
      method: 'POST',
      body: '{"a":1}',
      headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
    });
  });

  it('sees the real 3xx and follows it by hand, checking every hop', async () => {
    const seen: string[] = [];
    const result = await executeHttpTool(toolFor('/redirect-307', 'POST', { a: 1 }), {}, {
      approveUrl: (url) => (seen.push(url.pathname), true),
    });
    expect(seen).toEqual(['/redirect-307', '/echo']);
    expect(parsedBody(result)).toMatchObject({ method: 'POST', body: '{"a":1}' });
    expect(result.ok && result.response.url).toBe(`${base}/echo`);
  });

  it('turns POST into GET on 302', async () => {
    const result = await executeHttpTool(toolFor('/redirect-302', 'POST', { a: 1 }), {});
    expect(parsedBody(result)).toMatchObject({ method: 'GET', body: '' });
  });

  it('drops caller headers when the redirect changes origin', async () => {
    const result = await executeHttpTool(toolFor('/redirect-other-origin'), {}, { headers: { authorization: 'Bearer t' } });
    expect(parsedBody(result).headers.authorization).toBeUndefined();
  });

  it('blocks a redirect target that is not approved before connecting to it', async () => {
    const result = await executeHttpTool(toolFor('/redirect-other-origin'), {}, {
      approveUrl: (url) => url.origin === base,
    });
    expect(!result.ok && result.error.code).toBe('url_rejected');
  });
});

describe('real fetch — limits', () => {
  it('counts bytes after decompression', async () => {
    const result = await executeHttpTool(toolFor('/gzip'), {});
    expect(parsedBody(result).text).toHaveLength(1000);
    expect(result.ok && result.response.bytes).toBe(JSON.stringify({ text: 'a'.repeat(1000) }).length);
  });

  it('stops a gzip bomb whose content-length looks harmless', async () => {
    const result = await executeHttpTool(toolFor('/gzip-bomb'), {}, { maxResponseBytes: 100 * 1024 });
    expect(!result.ok && result.error.code).toBe('too_large');
  });

  it('stops an endless body', async () => {
    const result = await executeHttpTool(toolFor('/endless'), {}, { maxResponseBytes: 256 * 1024 });
    expect(!result.ok && result.error.code).toBe('too_large');
  });

  it('times out a server that never answers', async () => {
    const result = await executeHttpTool(toolFor('/slow'), {}, { timeoutMs: 200 });
    expect(!result.ok && result.error.code).toBe('timeout');
  });

  it('times out a body that stops half-way', async () => {
    const result = await executeHttpTool(toolFor('/slow-body'), {}, { timeoutMs: 200 });
    expect(!result.ok && result.error.code).toBe('timeout');
  });

  it('reports a refused connection as a network error', async () => {
    const closed = createServer();
    const url = await listen(closed);
    closed.close();
    const tool = assertHttpTool({ inputSchema: { type: 'object' }, config: { method: 'GET', url: `${url}/x` } });
    const result = await executeHttpTool(tool, {});
    expect(!result.ok && result.error.code).toBe('network');
  });
});
