![http-tools: turn HTTP APIs into AI tools the model can't misuse](.github/assets/banner.png)

# @axium-lab/http-tools

[![npm version](https://img.shields.io/npm/v/@axium-lab/http-tools)](https://www.npmjs.com/package/@axium-lab/http-tools)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Define a tool as an HTTP call with `{{placeholders}}`, validate it, and run it safely when an AI
calls it. The AI fills in a few arguments; everything else in the request is fixed by whoever
defined the tool.

- **Safe templating.** Each value is encoded for where it lands: path, query, header or JSON
  body. An argument can never change the host, add a header or break out of a JSON string.
- **Validated twice.** The definition when it is saved; the arguments, against the tool's
  `inputSchema`, before anything is rendered.
- **Bounded execution.** Timeout, a byte cap counted after decompression, cancellation, and
  redirects followed by hand so every hop can be approved.
- **MCP-ready.** `toCallToolResult()` turns any outcome into a `CallToolResult` the model can
  read, without leaking internal addresses.

Isomorphic (Node, Bun, Deno, edge, browser) with no runtime dependencies: `zod` is a
`peerDependency`. Executing calls is meant for servers; validating and previewing work anywhere.

```bash
npm install @axium-lab/http-tools zod
```

## A tool

The AI sends two arguments; the project, the issue type and the labels are fixed.

```ts
const definition = {
  inputSchema: {
    type: 'object',
    properties: {
      summary: { type: 'string', maxLength: 255 },
      priority: { type: 'string', enum: ['High', 'Medium', 'Low'], default: 'Medium' },
    },
    required: ['summary'],
  },
  config: {
    method: 'POST',
    url: 'https://acme.atlassian.net/rest/api/3/issue',
    headers: { Accept: 'application/json' },
    body: {
      type: 'json',
      value: {
        fields: {
          project: { key: 'OPS' },
          issuetype: { name: 'Task' },
          summary: '{{summary}}',
          priority: { name: '{{priority}}' },
          labels: ['axium', 'ai-generated'],
        },
      },
    },
  },
};
```

## Saving it

```ts
import { parseHttpTool } from '@axium-lab/http-tools';

const result = parseHttpTool(definition); // never throws, never touches the network

if (!result.ok) {
  return res.status(422).json({ details: result.errors });
}

await store.save(result.value); // canonical: header names lower-cased, URL normalized…
```

Each issue has `path` (to highlight the field in a form), `field` (`config.body.value.fields.summary`),
a stable `code` (`placeholder.unknown`) and a `message`. `result.warnings` do not block: an
`inputSchema` property no placeholder uses, or a plain `http:` URL.

`assertHttpTool()` does the same and throws `HttpToolValidationError` (with `.issues`).

## Calling it

```ts
import { executeHttpTool, toCallToolResult } from '@axium-lab/http-tools';

const execution = await executeHttpTool(tool, args, {
  headers: { authorization: `Basic ${credentials}` }, // yours; they win over the config's
  approveUrl: (url) => egress.allows(url),            // first URL and every redirect
  timeoutMs: 30_000,                                  // default 30 s
  maxResponseBytes: 1_000_000,                        // default 10 MiB
  signal: request.signal,
});

log(execution);                    // full detail, for you
return toCallToolResult(execution); // what the model reads
```

`executeHttpTool` never throws for an expected failure:

```ts
{ ok: true,  response: { status, headers, body, bytes, durationMs, url } }
{ ok: false, error: { code, message, issues? } }
// code: invalid_arguments | url_rejected | timeout | aborted | too_large | too_many_redirects | network
```

A 4xx or 5xx is a response, not a failure: the call worked. `toCallToolResult` decides what the
model sees:

| Outcome | `isError` | Text |
|---|---|---|
| 2xx / 3xx | `false` | The body as sent |
| 4xx / 5xx | `true` | `HTTP 400 Bad Request` and the body, cut to 2000 characters |
| Binary content | `true` | `The API returned binary content (application/pdf, 51 KB)…` |
| Invalid arguments | `true` | One line per issue, so the model can fix its call |
| Any other failure | `true` | A fixed sentence, e.g. `The API could not be reached.` |

## Previewing without sending

```ts
import { renderRequest } from '@axium-lab/http-tools';

renderRequest(tool, { summary: 'DB down' });
// { ok: true, value: {
//     method: 'POST',
//     url: 'https://acme.atlassian.net/rest/api/3/issue',
//     headers: { accept: 'application/json', 'content-type': 'application/json' },
//     body: '{"fields":{"project":{"key":"OPS"},…,"summary":"DB down","priority":{"name":"Medium"},…}}' } }
```

`validateArguments(tool, args)` runs only the argument check. For a console, `listPlaceholders(config)`
lists every placeholder while the admin types, `httpToolJsonSchema()` describes the config for a
form or a JSON editor, and `HTTP_METHODS` / `BODY_TYPES` fill the selects.

## The config

| Field | |
|---|---|
| `method` | `GET` `POST` `PUT` `PATCH` `DELETE` `QUERY` |
| `url` | Absolute `http:`/`https:`. Placeholders only in the path; no query string, no fragment |
| `query` | `{ name: value }`. Placeholders only in values |
| `headers` | `{ name: value }`. Placeholders only in values. `host`, `content-length` and the like are refused |
| `body` | `{ type: 'json', value }`: any JSON, placeholders anywhere but in keys. Not on `GET` |

### Placeholders

`{{name}}`, where `name` is an `inputSchema` property: letters, digits and underscores. Nothing
else: no spaces inside the braces, no dotted paths, no logic.

| Where | Rendering |
|---|---|
| URL path | URL-encoded inside its segment: `A/77` → `A%2F77`. Empty, `.` or `..` are refused |
| Query value | URL-encoded (`%20` for spaces). An array becomes a repeated key: `ids=1&ids=2` |
| Header value | As text; CR, LF and non-ASCII are refused |
| JSON, whole string `"{{x}}"` | The argument with its type: `19.9`, `true`, `["a","b"]` |
| JSON, inside text `"Order {{id}}"` | As text, then the whole body is serialized once |

An optional argument that was not sent takes its `default`; without one, the query parameter,
header or body property that holds it is left out. Optional arguments without a default are only
accepted where they can be left out, and that is checked when the tool is saved.

### `inputSchema`

A closed subset of JSON Schema, so every constraint the model is shown is one that is enforced:
an object root with `properties`, `required` and `additionalProperties: false`; properties of
type `string` (`enum`, `minLength`, `maxLength`, `format`), `number` / `integer`
(`minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`), `boolean`, and `array` of those
(`minItems`, `maxItems`); `title`, `description` and `default` anywhere. Anything else, such as
`$ref`, `oneOf` or a nested object, is refused when the tool is saved.

`pattern` is refused on purpose: a regular expression written by the tool's author and run on
the model's input can backtrack for minutes and block the server (ReDoS). A wrong format is
still caught by the remote API, whose 400 the model reads and can act on.

Arguments are never coerced: `"5"` is not a number. `null` on an optional argument counts as not
sent.

## Security notes

- `approveUrl` sees URLs, not resolved IP addresses. A public name that resolves to a private
  address has to be stopped by your egress (firewall, proxy) or, in Node, by a global dispatcher.
- Your `headers` are dropped for good once a redirect leaves the original origin.

## Development

```bash
bun install
bun run typecheck
bun run test          # Node: stubbed fetch, plus a local server for the real fetch
bun run test:bun      # the same suite on the Bun runtime
bun run test:manual   # end to end against https://api.llm-mock.dev (needs internet)
bun run build
```

## Releasing

1. Bump `version` in `package.json`.
2. Move the `[Unreleased]` entries in `CHANGELOG.md` to a new `## [X.Y.Z] — YYYY-MM-DD` section.
3. Commit on `main` and leave the working tree clean.
4. Check you are logged in to npm (`npm whoami`).
5. Run `./scripts/release.sh` (`--dry-run` first to see what it would do).

The script checks the tree, tag and registry, runs typecheck, both test suites and a clean build,
then tags `vX.Y.Z`, pushes, and publishes last — a tag can be deleted, a published version cannot.
