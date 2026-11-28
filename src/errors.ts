import type { ZodError } from 'zod';

import type { HttpToolIssue } from './types/issue.js';

export function toField(path: readonly (string | number)[]): string {
  return path.length === 0 ? '(root)' : path.join('.');
}

export function issue(path: (string | number)[], code: string, message: string): HttpToolIssue {
  return { path, field: toField(path), code, message };
}

export function fromZodError(error: ZodError): HttpToolIssue[] {
  return error.issues.map((raw) => {
    const path = raw.path.map((segment) => (typeof segment === 'number' ? segment : String(segment)));
    // Our own checks carry a stable code in `params`; zod's built-ins only have `code`.
    const params = (raw as { params?: { code?: unknown } }).params;
    const code = typeof params?.code === 'string' ? params.code : raw.code;
    return { path, field: toField(path), code, message: raw.message };
  });
}

export class HttpToolValidationError extends Error {
  readonly issues: HttpToolIssue[];

  constructor(issues: HttpToolIssue[]) {
    super(`Invalid HTTP tool: ${issues.map((i) => `${i.field}: ${i.message}`).join('; ')}`);
    this.name = 'HttpToolValidationError';
    this.issues = issues;
  }
}
