import { validateArguments } from './input-schema/validate.js';
import { renderHeaders, renderJsonBody, renderPath, renderQuery } from './template/render.js';
import type { HttpTool } from './tool.js';
import type { HttpToolIssue } from './types/issue.js';
import type { RenderedRequest } from './types/request.js';

export type RenderResult = { ok: true; value: RenderedRequest } | { ok: false; errors: HttpToolIssue[] };

/**
 * Splits the stored URL into its origin and its path template. The origin never contains a
 * placeholder (`parseHttpTool` refuses it), so it is copied as is and no argument can
 * change where the request goes.
 */
function splitUrl(url: string): { origin: string; path: string } {
  const pathStart = url.indexOf('/', url.indexOf('://') + 3);
  return { origin: url.slice(0, pathStart), path: url.slice(pathStart) };
}

/**
 * Turns a tool and the AI's arguments into the exact request that would be sent, without
 * sending it. Arguments are validated first; nothing is rendered from unchecked input.
 *
 * Expects a tool returned by `parseHttpTool` or `assertHttpTool`: rendering relies on the
 * guarantees that parsing gives, such as optional arguments only sitting where they can be
 * left out.
 */
export function renderRequest(tool: HttpTool, args: unknown): RenderResult {
  const validated = validateArguments(tool, args);
  if (!validated.ok) return validated;

  const values = validated.value;
  const { method, url, query, headers, body } = tool.config;
  const errors: HttpToolIssue[] = [];

  const { origin, path } = splitUrl(url);
  const queryString = renderQuery(query, values);
  const renderedUrl = `${origin}${renderPath(path, values, errors)}${queryString === '' ? '' : `?${queryString}`}`;

  const renderedHeaders = renderHeaders(headers, values, errors);
  const renderedBody = body === undefined ? undefined : renderJsonBody(body.value, values);

  if (errors.length > 0) return { ok: false, errors };

  const request: RenderedRequest = { method, url: renderedUrl, headers: renderedHeaders };
  if (renderedBody !== undefined) {
    // The config may already say something more specific, such as `application/vnd.api+json`.
    if (!('content-type' in renderedHeaders)) renderedHeaders['content-type'] = 'application/json';
    request.body = renderedBody;
  }
  return { ok: true, value: request };
}
