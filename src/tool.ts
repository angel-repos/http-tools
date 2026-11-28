import * as z from 'zod';

import { httpToolConfigSchema } from './config/index.js';
import { issue } from './errors.js';
import { parseInputSchema } from './input-schema/parse.js';
import type { InputSchema } from './input-schema/types.js';
import { locatePlaceholders } from './template/list.js';
import type { HttpToolIssue } from './types/issue.js';

const inputSchema = z.unknown().transform((value, ctx): InputSchema => {
  const result = parseInputSchema(value);
  if (result.ok) return result.value;
  for (const error of result.errors) {
    ctx.addIssue({ code: 'custom', path: error.path, message: error.message, params: { code: error.code } });
  }
  return z.NEVER;
});

/**
 * A tool is its arguments plus its request template. They are stored in different columns
 * but validated together: whether a placeholder points at a real argument is the check
 * that catches most mistakes, and it needs both.
 */
export const httpToolSchema = z.strictObject({
  inputSchema,
  config: httpToolConfigSchema,
});

export type HttpTool = z.output<typeof httpToolSchema>;
export type HttpToolInput = z.input<typeof httpToolSchema>;

export interface ToolFindings {
  errors: HttpToolIssue[];
  warnings: HttpToolIssue[];
}

/**
 * Rules that need both halves. Runs on an already canonical tool, so header paths use the
 * lower-cased names the tool is stored with.
 */
export function checkTool(tool: HttpTool): ToolFindings {
  const errors: HttpToolIssue[] = [];
  const warnings: HttpToolIssue[] = [];
  const { properties, required } = tool.inputSchema;
  const used = new Set<string>();

  for (const site of locatePlaceholders(tool.config)) {
    const path = ['config', ...site.path];
    const property = properties[site.name];

    if (property === undefined) {
      errors.push(issue(path, 'placeholder.unknown', `"{{${site.name}}}" is not a property of inputSchema`));
      continue;
    }
    used.add(site.name);

    // With a default the argument always has a value, so where it sits does not matter.
    const alwaysPresent = required.includes(site.name) || property.default !== undefined;
    if (!alwaysPresent && !site.omittable) {
      errors.push(
        issue(
          path,
          'placeholder.optional_not_omittable',
          `"${site.name}" is optional and has no default, but it sits where it cannot be left out; make it required, give it a default, or use it as a whole value`,
        ),
      );
    }

    // An array only has a rendering as a whole query value (repeated key) or a whole JSON value.
    const arrayFits = site.whole && (site.context === 'query' || site.context === 'body');
    if (property.type === 'array' && !arrayFits) {
      errors.push(
        issue(path, 'placeholder.not_scalar', `"${site.name}" is an array; it can only be a whole query or body value`),
      );
    }
  }

  for (const name of Object.keys(properties)) {
    if (!used.has(name)) {
      warnings.push(
        issue(
          ['inputSchema', 'properties', name],
          'placeholder.unused_property',
          `"${name}" is never used: the AI will fill it and it will go nowhere`,
        ),
      );
    }
  }

  if (tool.config.url.startsWith('http:')) {
    warnings.push(issue(['config', 'url'], 'url.insecure', 'The request is sent unencrypted over http'));
  }

  return { errors, warnings };
}
