// 1. Defining a tool: what the console and the API use when a tool is saved.
export { assertHttpTool, httpToolSchema, parseHttpTool } from './definition/parse.js';
export type { HttpTool, HttpToolInput, ParseResult } from './definition/parse.js';
export { BODY_TYPES, HTTP_METHODS, httpToolConfigSchema, httpToolJsonSchema } from './definition/config.js';
export type { BodyType, HttpMethod, HttpToolConfig, HttpToolConfigInput } from './definition/config.js';
export { FORBIDDEN_HEADERS } from './definition/headers.js';
export type {
  ArrayProperty,
  BooleanProperty,
  InputSchema,
  NumberProperty,
  PropertySchema,
  ScalarProperty,
  StringProperty,
} from './definition/input-schema.js';
export { listPlaceholders } from './placeholders.js';
export type { PlaceholderRef } from './placeholders.js';

// 2. Checking what the AI sent.
export { validateArguments } from './arguments.js';
export type { ArgumentsResult } from './arguments.js';

// 3. Building the request, without sending it.
export { renderRequest } from './render.js';
export type { RenderedRequest, RenderResult } from './render.js';

// 4. Sending it.
export { DEFAULT_MAX_RESPONSE_BYTES, DEFAULT_TIMEOUT_MS, executeHttpTool, MAX_REDIRECTS } from './execute.js';
export type {
  ExecuteOptions,
  ExecutionError,
  ExecutionErrorCode,
  ExecutionResult,
  HttpToolResponse,
} from './execute.js';

// 5. Answering an MCP client.
export { ERROR_BODY_MAX_CHARS, toCallToolResult } from './mcp.js';
export type { CallToolResult, TextContent } from './mcp.js';

// Shared by every step.
export { HttpToolValidationError } from './issues.js';
export type { HttpToolIssue } from './issues.js';
