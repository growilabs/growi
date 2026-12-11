/**
 * ComposeViewController
 *
 * Handles POST /internal/compose-view — the RPC endpoint that apps/app calls
 * to obtain (or refresh) a per-user view ref before initiating a git clone or
 * fetch operation.
 *
 * Authentication is enforced by SharedSecretAuth on every route in this
 * controller (requirement 7.1–7.5).
 *
 * On success the endpoint delegates to VaultViewComposer.compose() and returns
 * the viewRef and the commitOid at its tip (requirement 4.1).
 */

import {
  type ComposeViewRequest,
  type ComposeViewResponse,
  type LegacyComposeViewRequest,
  VAULT_PLACEMENT_FORMAT_VERSION,
} from '@growi/core/dist/interfaces/vault';
import { BodyParams, UseBefore } from '@tsed/common';
import { Controller } from '@tsed/di';
import {
  BadRequest,
  Conflict,
  InternalServerError,
  ServiceUnavailable,
} from '@tsed/exceptions';
import { Logger } from '@tsed/logger';
import { Post, Returns } from '@tsed/schema';

import { SharedSecretAuth } from '../middlewares/shared-secret-auth.js';
import {
  parseVaultReader,
  readableNamespaces,
} from '../services/placement/index.js';
import { readFormatState } from '../services/vault-format-gate.js';
import * as VaultViewComposer from '../services/vault-view-composer.js';

@Controller('/internal/compose-view')
@UseBefore(SharedSecretAuth)
export class ComposeViewController {
  constructor(private readonly logger: Logger) {}

  /**
   * Compose (or retrieve from cache) the per-user view ref.
   *
   * SharedSecretAuth rejects unauthenticated callers with 401 before this
   * handler is invoked (requirement 7.1).
   *
   * @param body - userId and list of accessible namespaces from apps/app.
   * @returns viewRef and commitOid for the caller to use with git upload-pack.
   */
  @Post('/')
  @(Returns(200).ContentType('application/json'))
  @Returns(400)
  @Returns(401)
  @Returns(409)
  @Returns(500)
  @Returns(503)
  async composeView(
    @BodyParams() body: ComposeViewRequest | LegacyComposeViewRequest,
  ): Promise<ComposeViewResponse> {
    const { userId, namespaces } = this.resolveRequest(body);

    try {
      return await VaultViewComposer.compose(userId, namespaces);
    } catch (err) {
      this.logger.error('compose-view failed', err);
      throw new InternalServerError(
        err instanceof Error ? err.message : 'compose-view failed',
      );
    }
  }

  /**
   * Turns either request shape into what the composer needs. The legacy shape
   * (userId + namespaces) is accepted until apps/app sends readers; it is not
   * gated, since it never carried a format version.
   */
  private resolveRequest(body: ComposeViewRequest | LegacyComposeViewRequest): {
    userId: string;
    namespaces: ReadonlyArray<string>;
  } {
    if (typeof body !== 'object' || body === null) {
      throw new BadRequest('request body must be an object');
    }

    if ('reader' in body) {
      const parsed = parseVaultReader(body.reader);
      if (!parsed.ok) {
        throw new BadRequest(parsed.reason);
      }
      if (typeof body.expectedFormatVersion !== 'number') {
        throw new BadRequest('expectedFormatVersion must be a number');
      }
      if (body.expectedFormatVersion !== VAULT_PLACEMENT_FORMAT_VERSION) {
        throw new Conflict(
          `format version mismatch: vault-manager is at ${VAULT_PLACEMENT_FORMAT_VERSION}, request expects ${body.expectedFormatVersion}`,
        );
      }
      if (readFormatState().kind === 'rebuild-required') {
        throw new ServiceUnavailable('vault content is being rebuilt');
      }
      return {
        userId: parsed.reader.userId,
        namespaces: readableNamespaces(parsed.reader),
      };
    }

    const { userId } = body;
    if (typeof userId !== 'string' || userId === '') {
      throw new BadRequest('userId must be a non-empty string');
    }
    return { userId, namespaces: body.namespaces };
  }
}
