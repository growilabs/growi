import { pipeline } from 'node:stream/promises';
import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';
import type { Request, RequestHandler, Response, Router } from 'express';
import express from 'express';

import { SupportedAction } from '~/interfaces/activity';
import loginRequiredFactory from '~/server/middlewares/login-required';
import { generateUnavailableWhenMaintenanceModeMiddlewareForApi } from '~/server/middlewares/unavailable-when-maintenance-mode';
import loggerFactory from '~/utils/logger';

import type { VaultActivityRecorder } from '../interfaces/vault-activity-recorder';
import { createVaultAuthChallenge } from '../middlewares/vault-auth-challenge';
import {
  createVaultCredentialAdapter,
  type VaultAuthenticatedReq,
} from '../middlewares/vault-pat-auth';
import { VaultSyncState } from '../models/vault-sync-state';
import { resolveGroupIds } from '../services/reader-identity';
import { vaultManagerClient } from '../services/vault-manager-client';
import { VaultManagerHttpError } from '../services/vault-manager-http-error';
import { decideReadiness } from '../services/vault-readiness';
import { vaultSettingsService } from '../services/vault-settings-service';

const logger = loggerFactory('growi:features:growi-vault:routes:vault-gateway');

// ============================================================================
// Types
// ============================================================================

/**
 * Dependencies injected into the VaultGatewayRouter factory.
 * Using dependency injection keeps the router testable without side effects.
 */
export interface VaultGatewayRouterDeps {
  /**
   * Crowi instance used to build the standard middleware chain
   * (maintenanceMode + loginRequiredFactory). When omitted, those middlewares
   * are skipped (test mode only) — mirroring vault-page / vault-admin.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly crowi?: any;
  /**
   * Credential adapter (seam #1) Express middleware. Defaults to
   * `createVaultCredentialAdapter(createActivity)`. Tests may inject a stub.
   */
  readonly vaultPatAuth?: RequestHandler;
  /**
   * Optional activity logger callback. Called fire-and-forget after a
   * successful git operation, and on auth failures (via the 401 challenge).
   * Accepts the same shape as activityService.createActivity().
   *
   * Keeping this as an optional callback (rather than accepting the full Crowi
   * object) limits coupling to the audit log interface alone.
   */
  readonly createActivity?: VaultActivityRecorder;
}

// ============================================================================
// Internal helpers
// ============================================================================

const REBUILD_REQUIRED_MESSAGE =
  'GROWI Vault content must be rebuilt before it can be cloned. Please ask your administrator to rebuild it from the Admin UI (/admin/vault).';

const VERSION_MISMATCH_MESSAGE =
  'GROWI Vault is running an incompatible vault-manager version. Please ask your administrator to update the vault-manager service.';

/**
 * Check that vaultEnabled=true, the content format is current, and bootstrapState==='done'.
 * Returns true when the gateway should proceed, false when a 404/503 was already sent.
 */
async function assertGatewayReady(
  req: Request,
  res: Response,
): Promise<boolean> {
  // Feature flag check (req 1.4).
  // 404 (not 503) because a disabled feature is a permanent configuration state,
  // not a transient unavailability — there is no Retry-After that would help.
  // From the client's perspective the repository simply does not exist on this server.
  const settings = await vaultSettingsService.getSettings();
  if (!settings.enabled) {
    logger.info(
      { path: req.originalUrl },
      'Vault gateway rejected: feature flag is disabled (VAULT_ENABLED). Responding 404.',
    );
    res.status(404).send('GROWI Vault is not enabled');
    return false;
  }

  // Content format version + bootstrap state (req 1.5, 7.2, 9.1)
  const syncState = await VaultSyncState.findById('singleton').lean();
  const readiness = decideReadiness({
    bootstrapState: syncState?.bootstrapState ?? null,
    contentFormatVersion: syncState?.contentFormatVersion,
  });
  if (readiness.kind === 'rebuild-required') {
    logger.warn(
      { path: req.originalUrl },
      'Vault gateway rejected: content format version is not current. Responding 503. Rebuild from /admin/vault.',
    );
    res.status(503).send(REBUILD_REQUIRED_MESSAGE);
    return false;
  }
  if (readiness.kind === 'bootstrap-not-done') {
    const bootstrapState = readiness.state;
    // A rebuild in flight ('running', then 'verifying' while vault-manager
    // rebuilds) gets Retry-After; 'pending' and 'failed' won't change without
    // admin action.
    const rebuilding =
      bootstrapState === 'running' || bootstrapState === 'verifying';
    if (rebuilding) {
      res.set('Retry-After', '60');
    }
    const message = (() => {
      if (rebuilding) {
        return 'GROWI Vault is initialising (bootstrap in progress). Please retry in a few minutes.';
      }
      switch (bootstrapState) {
        case 'pending':
          return 'GROWI Vault has not been initialised. Please ask your administrator to run the bootstrap from the Admin UI (/admin/vault).';
        case 'failed':
          return 'GROWI Vault initialisation failed. Please ask your administrator to re-run the bootstrap from the Admin UI (/admin/vault).';
        default:
          return 'GROWI Vault is not ready. Please retry later.';
      }
    })();
    logger.warn(
      { path: req.originalUrl, bootstrapState },
      `Vault gateway rejected: bootstrap is not done (state=${bootstrapState}). Responding 503. Run bootstrap from /admin/vault.`,
    );
    res.status(503).send(message);
    return false;
  }

  return true;
}

/**
 * Read the authenticated identity off the request.
 *
 * The credential adapter (seam #1) populated `req.user` with a securely
 * serialized user (when a valid PAT was presented). The reader sent to
 * vault-manager comes from this identity only (req 10.1). Returns null when no user is present, which happens on
 * the crowi-less path where `loginRequiredFactory` does not run.
 */
function readIdentity(req: Request): { userId: string } | null {
  const authedReq = req as VaultAuthenticatedReq;
  const rawUser = authedReq.user as
    | { _id?: { toString(): string } }
    | undefined;
  const userId = rawUser?._id?.toString();
  if (userId == null) return null;
  return { userId };
}

/**
 * vault-manager answers that mean "this vault-manager and this app do not
 * agree on the format": 409 from the version check, and 400 because the
 * gateway only sends well-formed readers, so a manager that rejects the
 * request shape is an old one.
 */
const isVersionMismatch = (err: VaultManagerHttpError): boolean =>
  err.status === 409 || err.status === 400;

type ComposeOutcome =
  | { readonly ok: true; readonly viewRef: string }
  | { readonly ok: false };

/**
 * Compose the per-user view for the authenticated reader and, on failure,
 * write the response (503 for version problems, a rebuild, or an unreachable
 * vault-manager; 502 for other upstream errors; 500 when group lookup fails).
 */
async function composeViewOrRespond(
  userId: string,
  res: Response,
  context: string,
): Promise<ComposeOutcome> {
  let groupIds: string[];
  try {
    groupIds = await resolveGroupIds(userId);
  } catch (err) {
    logger.error({ err }, 'Failed to resolve reader group ids');
    res.status(500).send('Internal Server Error');
    return { ok: false };
  }

  try {
    const composed = await vaultManagerClient.composeView({
      reader: { userId, groupIds },
      expectedFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
    });
    return { ok: true, viewRef: composed.viewRef };
  } catch (err) {
    logger.warn({ err }, `compose-view RPC failed (${context})`);
    if (err instanceof VaultManagerHttpError) {
      if (isVersionMismatch(err)) {
        res.status(503).send(VERSION_MISMATCH_MESSAGE);
        return { ok: false };
      }
      if (err.status === 503) {
        res.status(503).send(REBUILD_REQUIRED_MESSAGE);
        return { ok: false };
      }
    }
    // Distinguish connection errors (503) from RPC errors (502)
    const isConnectionError =
      err instanceof Error &&
      (err.message.includes('ECONNREFUSED') ||
        err.message.includes('ENOTFOUND') ||
        err.message.includes('fetch failed'));
    res.status(isConnectionError ? 503 : 502).send('Upstream error');
    return { ok: false };
  }
}

// ============================================================================
// Router factory
// ============================================================================

/**
 * Create and return the Express Router that handles all `/vault.git/*`
 * paths.
 *
 * Mount point: `/vault.git`
 * (Registered by the app's top-level router at `/vault.git`.)
 *
 * Authentication / authorisation is composed from the canonical apps/app
 * middleware chain so the gateway shares GROWI's single source of truth instead
 * of re-implementing authz (req 11):
 *
 *   [maintenanceMode] → credentialAdapter (seam #1)
 *     → loginRequiredFactory(crowi, isGuestAllowed=false, rejectWithChallenge) → handler
 *
 * The rate limiter is applied at the mount point (server/routes/index.js,
 * req 10.3) so it is intentionally NOT added here.
 *
 * Intentional deviations from the standard write-API chain (req 11.4 — these
 * are deliberate, not implicit drift):
 *  - No CSRF / `certifyOrigin`: git clients have no browser origin, and both
 *    `info/refs` (GET) and `git-upload-pack` (POST) are read-only.
 *  - No `excludeReadOnlyUser`: vault clone is read-only, so read-only users are
 *    allowed (the standard accessTokenParser rejects them for write-API safety).
 */
export const createVaultGatewayRouter = (
  deps: VaultGatewayRouterDeps = {},
): Router => {
  const { crowi, createActivity } = deps;
  const credentialAdapter =
    deps.vaultPatAuth ?? createVaultCredentialAdapter(createActivity);

  // Shared by the loginRequired fallback (seam #2: a git client cannot follow
  // the /login redirect) and the handlers' no-identity check.
  const rejectWithChallenge = createVaultAuthChallenge(createActivity);
  const router = express.Router();

  // --------------------------------------------------------------------------
  // Standard middleware chain (req 11).
  //
  // When crowi is omitted (legacy unit tests) the maintenanceMode +
  // loginRequired middlewares are skipped, mirroring vault-page / vault-admin.
  // The credential adapter always runs so handlers can read req.user.
  // --------------------------------------------------------------------------
  const authMiddlewares: RequestHandler[] =
    crowi != null
      ? [
          generateUnavailableWhenMaintenanceModeMiddlewareForApi(crowi),
          credentialAdapter,
          loginRequiredFactory(crowi, false, rejectWithChallenge),
        ]
      : [credentialAdapter];

  // --------------------------------------------------------------------------
  // ANY /vault.git/git-receive-pack → 403 read-only (req 1.3)
  // Must be registered before the more specific GET/POST handlers.
  // Push rejection is unconditional and precedes auth — a write attempt is
  // always refused regardless of credential.
  // --------------------------------------------------------------------------
  router.all('/git-receive-pack', (_req: Request, res: Response) => {
    res.status(403).type('text/plain').send('read-only repository');
  });

  // --------------------------------------------------------------------------
  // GET /vault.git/info/refs  (clone / fetch discovery)
  // --------------------------------------------------------------------------
  router.get(
    '/info/refs',
    ...authMiddlewares,
    async (req: Request, res: Response) => {
      // Feature flag + bootstrap gate (req 1.4, 1.5)
      const ready = await assertGatewayReady(req, res);
      if (!ready) return;

      // Only git-upload-pack is supported (req 1.1 / Req 7)
      const { service } = req.query;
      if (service !== 'git-upload-pack') {
        res.status(400).send('Only git-upload-pack is supported');
        return;
      }

      // Identity resolved by the credential adapter + loginRequired chain.
      const identity = readIdentity(req);
      if (identity == null) {
        rejectWithChallenge(req, res);
        return;
      }
      const { userId } = identity;

      // Resolve the reader's groups and compose the per-user view in
      // vault-manager (req 6.1, 10.1)
      const composed = await composeViewOrRespond(userId, res, 'info/refs');
      if (!composed.ok) return;
      const { viewRef } = composed;

      // Audit log: clone-prepare (req 1.6)
      createActivity?.({
        ip: req.ip,
        endpoint: req.originalUrl,
        action: SupportedAction.ACTION_VAULT_CLONE_PREPARE,
        user: userId,
        snapshot: {},
      }).catch((err) =>
        logger.warn({ err }, 'Failed to record clone-prepare activity'),
      );

      // Proxy the git info/refs response from vault-manager (req 6.2)
      let proxyResult: Awaited<
        ReturnType<typeof vaultManagerClient.proxyGitRequest>
      >;
      try {
        proxyResult = await vaultManagerClient.proxyGitRequest({
          method: 'GET',
          path: '/internal/git/info/refs',
          viewRef,
          queryString: new URLSearchParams(
            req.query as Record<string, string>,
          ).toString(),
        });
      } catch (err) {
        logger.warn({ err }, 'git proxy request failed (info/refs)');
        const isConnectionError =
          err instanceof Error &&
          (err.message.includes('ECONNREFUSED') ||
            err.message.includes('ENOTFOUND') ||
            err.message.includes('fetch failed'));
        res.status(isConnectionError ? 503 : 502).send('Upstream error');
        return;
      }

      if (proxyResult.status >= 400) {
        res.status(502).send('Upstream returned an error');
        return;
      }

      // Forward Content-Type and status from the upstream response.
      res.status(proxyResult.status);
      const contentType =
        proxyResult.headers['content-type'] ??
        'application/x-git-upload-pack-advertisement';
      res.setHeader('Content-Type', contentType);

      try {
        await pipeline(proxyResult.body, res);
      } catch (err) {
        logger.warn({ err }, 'Stream pipeline error (info/refs)');
      }
    },
  );

  // --------------------------------------------------------------------------
  // POST /vault.git/git-upload-pack  (clone / fetch pack transfer)
  // --------------------------------------------------------------------------
  router.post(
    '/git-upload-pack',
    ...authMiddlewares,
    async (req: Request, res: Response) => {
      // Feature flag + bootstrap gate (req 1.4, 1.5)
      const ready = await assertGatewayReady(req, res);
      if (!ready) return;

      // Identity resolved by the credential adapter + loginRequired chain.
      const identity = readIdentity(req);
      if (identity == null) {
        rejectWithChallenge(req, res);
        return;
      }
      const { userId } = identity;

      // Resolve the reader's groups and compose the per-user view in
      // vault-manager (req 6.1, 10.1)
      const composed = await composeViewOrRespond(
        userId,
        res,
        'git-upload-pack',
      );
      if (!composed.ok) return;
      const { viewRef } = composed;

      // Proxy the pack upload to vault-manager (req 6.2)
      let proxyResult: Awaited<
        ReturnType<typeof vaultManagerClient.proxyGitRequest>
      >;
      try {
        proxyResult = await vaultManagerClient.proxyGitRequest({
          method: 'POST',
          path: '/internal/git/git-upload-pack',
          viewRef,
          requestBody: req,
        });
      } catch (err) {
        logger.warn({ err }, 'git proxy request failed (git-upload-pack)');
        const isConnectionError =
          err instanceof Error &&
          (err.message.includes('ECONNREFUSED') ||
            err.message.includes('ENOTFOUND') ||
            err.message.includes('fetch failed'));
        res.status(isConnectionError ? 503 : 502).send('Upstream error');
        return;
      }

      if (proxyResult.status >= 400) {
        res.status(502).send('Upstream returned an error');
        return;
      }

      // Forward Content-Type and status.
      res.status(proxyResult.status);
      const contentType =
        proxyResult.headers['content-type'] ??
        'application/x-git-upload-pack-result';
      res.setHeader('Content-Type', contentType);

      // Audit log: clone-complete (req 1.6)
      createActivity?.({
        ip: req.ip,
        endpoint: req.originalUrl,
        action: SupportedAction.ACTION_VAULT_CLONE_COMPLETE,
        user: userId,
        snapshot: {},
      }).catch((err) =>
        logger.warn({ err }, 'Failed to record clone-complete activity'),
      );

      try {
        await pipeline(proxyResult.body, res);
      } catch (err) {
        logger.warn({ err }, 'Stream pipeline error (git-upload-pack)');
      }
    },
  );

  // --------------------------------------------------------------------------
  // Catch-all: any other /vault.git/* path → 404 (req 1.7)
  // --------------------------------------------------------------------------
  router.all('*', (_req: Request, res: Response) => {
    res.status(404).send('Not Found');
  });

  return router;
};
