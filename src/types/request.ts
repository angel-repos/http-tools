import type { HttpMethod } from '../config/index.js';

/** A request ready to send: no placeholders left, everything encoded for its context. */
export interface RenderedRequest {
  method: HttpMethod;
  url: string;
  /** Lower-case names, config order, then `content-type` if the body needs one. */
  headers: Record<string, string>;
  body?: string;
}
