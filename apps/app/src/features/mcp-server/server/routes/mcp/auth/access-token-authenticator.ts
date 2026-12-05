// PROVISIONAL(remote-mcp-server-oauth): delete this file, together with its
// test, when the OAuth implementation of McpAuth replaces it. It must not ship
// in a release.
import type { IUserHasId } from '@growi/core';
import { serializeUserSecurely } from '@growi/core/dist/models/serializers';

import { extractBearerToken } from '~/server/middlewares/access-token-parser/extract-bearer-token';
import { isReadOnlyUser } from '~/server/middlewares/exclude-read-only-user';
import { isActiveUser } from '~/server/middlewares/login-required';
import { AccessToken } from '~/server/models/access-token';
import loggerFactory from '~/utils/logger';

import { MCP_REQUIRED_SCOPES } from '../../../services/required-scopes';
import type { McpAuthenticator, McpAuthResult } from './types';

const logger = loggerFactory(
  'growi:features:mcp-server:access-token-authenticator',
);

const MISSING_TOKEN: McpAuthResult = {
  authenticated: false,
  reason: 'missing_token',
};

// Unknown, expired and under-scoped tokens are indistinguishable in a single
// lookup, so the provisional authenticator never reports insufficient_scope.
const INVALID_TOKEN: McpAuthResult = {
  authenticated: false,
  reason: 'invalid_token',
};

const findUsableOwner = async (token: string): Promise<IUserHasId | null> => {
  const accessToken = await AccessToken.findUserIdByToken(
    token,
    MCP_REQUIRED_SCOPES,
  );
  if (accessToken == null) {
    return null;
  }

  const { user } = await accessToken.populate<{ user: IUserHasId | null }>(
    'user',
  );
  // Read-only rejection mirrors accessTokenParser; the active check is the
  // one loginRequired applies after the parser on ordinary API routes.
  if (user == null || isReadOnlyUser(user) || !isActiveUser(user)) {
    return null;
  }
  return user;
};

// Authenticates by a personal access token, for verification only (see
// research.md Decision「認証は `accessTokenParser` を使わず、独立した関数にする」).
export const authenticateByAccessToken: McpAuthenticator = async (req) => {
  const token = extractBearerToken(req.headers.authorization);
  if (token == null) {
    return MISSING_TOKEN;
  }

  try {
    const owner = await findUsableOwner(token);
    if (owner == null) {
      return INVALID_TOKEN;
    }
    return {
      authenticated: true,
      // Same serialized shape accessTokenParser puts on req.user, which every
      // IUserHasId-typed downstream service already receives.
      user: serializeUserSecurely(owner) as IUserHasId,
    };
  } catch (err) {
    logger.error({ err }, 'Failed to verify a Bearer access token');
    return INVALID_TOKEN;
  }
};
