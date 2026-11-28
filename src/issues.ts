import type * as z from 'zod';

export type Path = (string | number)[];

/**
 * A validation finding. `path` marks the field in a form, `field` is the same path as a
 * dotted string, and `code` is stable, for translations. Errors and warnings share it.
 */
export interface HttpToolIssue {
  path: Path;
  field: string;
  code: string;
  message: string;
}

export type Checked<T> = { ok: true; value: T } | { ok: false; errors: HttpToolIssue[] };

export function issue(path: Path, code: string, message: string): HttpToolIssue {
  return { path, field: path.length === 0 ? '(root)' : path.join('.'), code, message };
}

export function failed(path: Path, code: string, message: string): { ok: false; errors: HttpToolIssue[] } {
  return { ok: false, errors: [issue(path, code, message)] };
}

/** Hands our issues to zod, under `prefix`, keeping their codes. */
export function addToZod(ctx: z.core.$RefinementCtx, issues: HttpToolIssue[], prefix: Path = []): void {
  for (const found of issues) {
    ctx.addIssue({ code: 'custom', path: [...prefix, ...found.path], message: found.message, params: { code: found.code } });
  }
}

export function fromZodError(error: z.ZodError): HttpToolIssue[] {
  return error.issues.map((raw) => {
    const path = raw.path.map((segment) => (typeof segment === 'number' ? segment : String(segment)));
    // Our own rules carry their code in `params`; zod's built-in checks only have `code`.
    const params = (raw as { params?: { code?: unknown } }).params;
    return issue(path, typeof params?.code === 'string' ? params.code : raw.code, raw.message);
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
