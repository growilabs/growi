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

import type {
  ComposeViewRequest,
  ComposeViewResponse,
} from '@growi/core/dist/interfaces/vault';
import { BodyParams, UseBefore } from '@tsed/common';
import { Controller } from '@tsed/di';
import {
  BadRequest,
  InternalServerError,
  ServiceUnavailable,
} from '@tsed/exceptions';
import { Logger } from '@tsed/logger';
import { Post, Returns } from '@tsed/schema';

import { ClientFormatGuard } from '../middlewares/client-format-guard.js';
import { SharedSecretAuth } from '../middlewares/shared-secret-auth.js';
import {
  parseVaultReader,
  readableNamespaces,
} from '../services/placement/index.js';
import { readFormatState } from '../services/vault-format-gate.js';
import * as VaultViewComposer from '../services/vault-view-composer.js';

@Controller('/internal/compose-view')
@UseBefore(SharedSecretAuth, ClientFormatGuard)
export class ComposeViewController {
  constructor(private readonly logger: Logger) {}

  /**
   * Compose (or retrieve from cache) the per-user view ref.
   *
   * SharedSecretAuth rejects unauthenticated callers with 401 before this
   * handler is invoked (requirement 7.1). ClientFormatGuard rejects a missing
   * or different format version header with 409 before this handler runs.
   *
   * @param body - the reader whose view to compose.
   * @returns viewRef and commitOid for the caller to use with git upload-pack.
   */
  @Post('/')
  @(Returns(200).ContentType('application/json'))
  @Returns(400)
  @Returns(401)
  // 409 comes from ClientFormatGuard (the format version header check).
  @Returns(409)
  @Returns(500)
  @Returns(503)
  async composeView(
    @BodyParams() body: ComposeViewRequest,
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
   * Checks the request and turns its reader into what the composer needs:
   * the user and the namespaces that user may read.
   */
  private resolveRequest(body: ComposeViewRequest): {
    userId: string;
    namespaces: ReadonlyArray<string>;
  } {
    if (typeof body !== 'object' || body === null) {
      throw new BadRequest('request body must be an object');
    }
    const parsed = parseVaultReader(body.reader);
    if (!parsed.ok) {
      throw new BadRequest(parsed.reason);
    }
    if (readFormatState().kind === 'rebuild-required') {
      throw new ServiceUnavailable('vault content is being rebuilt');
    }
    return {
      userId: parsed.reader.userId,
      namespaces: readableNamespaces(parsed.reader),
    };
  }
}
