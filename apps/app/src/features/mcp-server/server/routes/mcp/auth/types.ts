import type { IUserHasId } from '@growi/core';
import type { Request, Response } from 'express';

import type { McpAuthExtra } from '../../../services/caller-context';

// missing_token:      no `Authorization: Bearer` header
// invalid_token:      the token is unknown, expired or revoked, or its owner may not use GROWI
// insufficient_scope: the token is valid but does not satisfy MCP_REQUIRED_SCOPES
export type McpAuthFailureReason =
  | 'missing_token'
  | 'invalid_token'
  | 'insufficient_scope';

export type McpAuthResult =
  | {
      readonly authenticated: true;
      readonly user: IUserHasId;
      // Opaque to the router and the tools: they carry it into the caller context unread.
      readonly extra?: McpAuthExtra;
    }
  | { readonly authenticated: false; readonly reason: McpAuthFailureReason };

// Resolves to a failed result only when the credentials are missing or not
// acceptable. A failure of the verification itself (a store error) rejects,
// and the router answers 500: a 401 would ask the client to authorize again.
export type McpAuthenticator = (req: Request) => Promise<McpAuthResult>;

export type McpAuthFailureResponder = (
  req: Request,
  res: Response,
  reason: McpAuthFailureReason,
) => void;

export type McpAuth = {
  readonly authenticate: McpAuthenticator;
  readonly respondAuthFailure: McpAuthFailureResponder;
};
