import type { HttpTool } from '../tool.js';
import type { HttpToolIssue } from './issue.js';

export type ParseResult =
  | { ok: true; value: HttpTool; warnings: HttpToolIssue[] }
  | { ok: false; errors: HttpToolIssue[] };
