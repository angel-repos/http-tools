/**
 * End to end against a real public API: https://api.llm-mock.dev, a deterministic mock of
 * LLM provider APIs. One low-code tool goes through every step the Axium API will run —
 * parse when the admin saves it, then execute and map to MCP when the AI calls it — and
 * prints what each step returns.
 *
 * Needs internet. Run it with `bun run test:manual`; `bun run test` skips it.
 */
import { describe, expect, it } from 'vitest';

import { executeHttpTool, parseHttpTool, toCallToolResult, type HttpTool } from '@axium-lab/http-tools';

/** A valid key of the public instance; llm-mock ships its keys in its repo. */
const AUTH = { authorization: 'Bearer sk-mock-key-01' };

const show = (label: string, value: unknown) => console.log(`\n── ${label}\n${JSON.stringify(value, null, 2)}`);

/**
 * What an admin would type in the console: the AI only sends the question; the model, the
 * system prompt and the temperature are fixed.
 */
const definition = {
  inputSchema: {
    type: 'object',
    description: 'Ask the assistant a question',
    properties: {
      question: { type: 'string', minLength: 1, maxLength: 2000 },
    },
    required: ['question'],
  },
  config: {
    method: 'POST',
    url: 'https://API.llm-mock.dev/openai/v1/chat/completions',
    headers: { Accept: 'application/json' },
    body: {
      type: 'json',
      value: {
        model: 'gpt-4o',
        temperature: 0,
        messages: [
          { role: 'system', content: 'You are a helpful assistant.' },
          { role: 'user', content: '{{question}}' },
        ],
      },
    },
  },
};

function parsed(): HttpTool {
  const result = parseHttpTool(definition);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.value;
}

describe('llm-mock — end to end', () => {
  it('saves the tool: validated and canonical', () => {
    const result = parseHttpTool(definition);
    show('parseHttpTool', result);
    expect(result.ok && result.value.config.url).toBe('https://api.llm-mock.dev/openai/v1/chat/completions');
    expect(result.ok && result.warnings).toEqual([]);
  });

  it('answers the AI', async () => {
    const execution = await executeHttpTool(parsed(), { question: 'Hello!' }, { headers: AUTH });
    show('executeHttpTool', execution);
    const result = toCallToolResult(execution);
    show('toCallToolResult', result);

    expect(execution.ok && execution.response.status).toBe(200);
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content[0]?.text ?? '').choices[0].message.content).toBe('Echo: Hello!');
  });

  it('shows the API error to the AI when the key is wrong', async () => {
    const result = toCallToolResult(
      await executeHttpTool(parsed(), { question: 'Hello!' }, { headers: { authorization: 'Bearer sk-wrong' } }),
    );
    show('wrong key', result);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/^HTTP 401 Unauthorized\n.*invalid_api_key/s);
  });

  it('shows an outage as an error', async () => {
    const result = toCallToolResult(
      await executeHttpTool(parsed(), { question: 'Hello!' }, { headers: { ...AUTH, 'x-llm-mock-status': '503' } }),
    );
    show('forced 503', result);
    expect(result.content[0]?.text).toMatch(/^HTTP 503 Service Unavailable\n/);
  });

  it('lets the AI fix invalid arguments, without calling the API', async () => {
    const result = toCallToolResult(await executeHttpTool(parsed(), { question: '', model: 'gpt-5' }, { headers: AUTH }));
    show('invalid arguments', result);
    expect(result.content[0]?.text).toBe(
      'Invalid arguments:\n- model: "model" is not an argument of this tool\n- question: Must have at least 1 character',
    );
  });

  it('never connects to a destination Axium does not approve', async () => {
    const execution = await executeHttpTool(parsed(), { question: 'Hello!' }, {
      headers: AUTH,
      approveUrl: (url) => url.hostname !== 'api.llm-mock.dev',
    });
    show('rejected destination (what Axium logs)', execution);
    show('rejected destination (what the AI reads)', toCallToolResult(execution));
    expect(!execution.ok && execution.error.code).toBe('url_rejected');
  });
});
