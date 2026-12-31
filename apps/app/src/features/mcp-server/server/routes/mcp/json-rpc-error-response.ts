import type { Response } from 'express';

export type JsonRpcErrorKind =
  | 'unauthorized'
  | 'forbidden'
  | 'tooManyRequests'
  | 'invalidRequest'
  | 'internalError';

interface JsonRpcErrorDefinition {
  readonly status: number;
  readonly code: number;
  readonly message: string;
}

// -32000 is the code the MCP SDK itself uses for HTTP-level errors
const JSON_RPC_ERRORS: Readonly<
  Record<JsonRpcErrorKind, JsonRpcErrorDefinition>
> = {
  unauthorized: { status: 401, code: -32000, message: 'Unauthorized.' },
  forbidden: { status: 403, code: -32000, message: 'Forbidden.' },
  tooManyRequests: { status: 429, code: -32000, message: 'Too many requests.' },
  invalidRequest: {
    status: 400,
    code: -32600,
    message: 'Invalid Request: batch requests are not supported.',
  },
  internalError: { status: 500, code: -32603, message: 'Internal error.' },
};

export const respondJsonRpcError = (
  res: Response,
  kind: JsonRpcErrorKind,
): void => {
  const { status, code, message } = JSON_RPC_ERRORS[kind];
  res
    .status(status)
    .json({ jsonrpc: '2.0', error: { code, message }, id: null });
};
