import { Readable } from 'node:stream';
import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';
import type { RequestHandler } from 'express';
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type Crowi from '~/server/crowi';
import { UserStatus } from '~/server/models/user/conts';

import { createVaultGatewayRouter } from './vault-gateway';

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

vi.mock('../models/vault-sync-state', () => ({
  VaultSyncState: {
    findById: vi.fn(),
  },
}));

vi.mock('../services/vault-settings-service', () => ({
  vaultSettingsService: {
    getSettings: vi.fn(),
  },
}));

vi.mock('../services/reader-identity', () => ({
  resolveGroupIds: vi.fn(),
}));

vi.mock('../services/vault-manager-client', () => ({
  vaultManagerClient: {
    composeView: vi.fn(),
    proxyGitRequest: vi.fn(),
  },
}));

// IMPORTANT: loginRequiredFactory is intentionally NOT mocked. The
// user-required decision MUST run through the real standard middleware so the
// gateway shares the single source of truth instead of re-implementing authz
// (req 11). The crowi stub drives the inputs.

// ---------------------------------------------------------------------------
// Import mocked modules so tests can configure them
// ---------------------------------------------------------------------------

import { VaultSyncState } from '../models/vault-sync-state';
import { resolveGroupIds } from '../services/reader-identity';
import { vaultManagerClient } from '../services/vault-manager-client';
import { VaultManagerHttpError } from '../services/vault-manager-http-error';
import { vaultSettingsService } from '../services/vault-settings-service';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

/** Create a minimal Express app that mounts the vault gateway router. */
function buildApp(deps: Parameters<typeof createVaultGatewayRouter>[0] = {}) {
  const app = express();
  app.use('/vault.git', createVaultGatewayRouter(deps));
  return app;
}

/**
 * Build a crowi stub that drives the REAL loginRequiredFactory and
 * maintenance-mode middleware. Guests may read, so a credential-less request
 * is refused only because the gateway does not admit guests.
 */
function buildCrowi(opts: { isMaintenanceMode?: boolean } = {}) {
  return mock<Crowi>({
    aclService: {
      isGuestAllowedToRead: vi.fn().mockReturnValue(true),
    },
    appService: {
      isMaintenanceMode: vi
        .fn()
        .mockReturnValue(opts.isMaintenanceMode ?? false),
    },
  });
}

/** Make VaultSyncState.findById return the given singleton fields. */
function mockSyncState(fields: {
  bootstrapState?: string;
  contentFormatVersion?: number | null;
}) {
  (VaultSyncState.findById as ReturnType<typeof vi.fn>).mockReturnValue({
    lean: vi.fn().mockResolvedValue(fields),
  });
}

/** Bootstrap done and the content in the format this app expects. */
function mockSyncStateDone() {
  mockSyncState({
    bootstrapState: 'done',
    contentFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
  });
}

/** Settings fixture with vault enabled. */
const enabledSettings = {
  enabled: true,
  managerEndpoint: 'http://vault-manager',
  managerInternalSecret: 'secret',
};

/** A valid git-upload-pack-advertisement stream. */
function makePackStream() {
  return Readable.from(['# service=git-upload-pack\n0000']);
}

/** Default successful proxy response. */
function makeProxyOkResponse(contentType: string) {
  return {
    status: 200,
    headers: { 'content-type': contentType },
    body: makePackStream(),
  };
}

/**
 * A credential-adapter middleware stub that resolves an authenticated user.
 * Mirrors the real adapter: populates req.user (with _id + ACTIVE status) and
 * stashes req.vaultScopes, then calls next().
 */
function authedAdapter(userId: string, scopes: ReadonlyArray<string> = []) {
  // biome-ignore lint/suspicious/noExplicitAny: minimal Express middleware stub
  return (req: any, _res: any, next: any) => {
    req.user = { _id: userId, status: 2 /* STATUS_ACTIVE */ };
    req.vaultScopes = scopes;
    next();
  };
}

/** A credential-adapter middleware stub that resolves no user (no credential presented). */
const noCredentialAdapter: RequestHandler = (_req, _res, next) => next();

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('VaultGatewayRouter', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  // -------------------------------------------------------------------------
  // Feature flag gate (no crowi needed — gate runs before auth middleware)
  // -------------------------------------------------------------------------

  describe('when vaultEnabled=false', () => {
    it('returns 404 for GET info/refs (feature is disabled, not transient unavailability)', async () => {
      (
        vaultSettingsService.getSettings as ReturnType<typeof vi.fn>
      ).mockResolvedValue({
        ...enabledSettings,
        enabled: false,
      });

      const app = buildApp();
      const res = await request(app).get(
        '/vault.git/info/refs?service=git-upload-pack',
      );

      expect(res.status).toBe(404);
      // Must not emit Retry-After — disabled is not a transient state
      expect(res.headers['retry-after']).toBeUndefined();
    });

    it('returns 404 for POST git-upload-pack (feature is disabled, not transient unavailability)', async () => {
      (
        vaultSettingsService.getSettings as ReturnType<typeof vi.fn>
      ).mockResolvedValue({
        ...enabledSettings,
        enabled: false,
      });

      const app = buildApp();
      const res = await request(app).post('/vault.git/git-upload-pack');

      expect(res.status).toBe(404);
      expect(res.headers['retry-after']).toBeUndefined();
    });
  });

  // -------------------------------------------------------------------------
  // Bootstrap state gate
  // -------------------------------------------------------------------------

  describe('when bootstrapState !== done', () => {
    it('returns 503 + Retry-After for GET info/refs when bootstrapState=running', async () => {
      (
        vaultSettingsService.getSettings as ReturnType<typeof vi.fn>
      ).mockResolvedValue(enabledSettings);
      mockSyncState({
        bootstrapState: 'running',
        contentFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      });

      const app = buildApp();
      const res = await request(app).get(
        '/vault.git/info/refs?service=git-upload-pack',
      );

      expect(res.status).toBe(503);
      expect(res.headers['retry-after']).toBe('60');
    });

    it('returns 503 without Retry-After for POST git-upload-pack when bootstrapState=pending', async () => {
      (
        vaultSettingsService.getSettings as ReturnType<typeof vi.fn>
      ).mockResolvedValue(enabledSettings);
      mockSyncState({
        bootstrapState: 'pending',
        contentFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      });

      const app = buildApp();
      const res = await request(app).post('/vault.git/git-upload-pack');

      expect(res.status).toBe(503);
      expect(res.headers['retry-after']).toBeUndefined();
    });

    it('returns 503 with "has not been initialised" message when bootstrapState=pending', async () => {
      (
        vaultSettingsService.getSettings as ReturnType<typeof vi.fn>
      ).mockResolvedValue(enabledSettings);
      mockSyncState({
        bootstrapState: 'pending',
        contentFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      });

      const app = buildApp();
      const res = await request(app).get(
        '/vault.git/info/refs?service=git-upload-pack',
      );

      expect(res.status).toBe(503);
      expect(res.text).toContain('has not been initialised');
    });

    it('returns 503 with "initialising (bootstrap in progress)" message when bootstrapState=running', async () => {
      (
        vaultSettingsService.getSettings as ReturnType<typeof vi.fn>
      ).mockResolvedValue(enabledSettings);
      mockSyncState({
        bootstrapState: 'running',
        contentFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      });

      const app = buildApp();
      const res = await request(app).get(
        '/vault.git/info/refs?service=git-upload-pack',
      );

      expect(res.status).toBe(503);
      expect(res.text).toContain('initialising (bootstrap in progress)');
    });

    it('returns 503 + Retry-After with the "bootstrap in progress" message while bootstrapState=verifying (rebuild still running)', async () => {
      (
        vaultSettingsService.getSettings as ReturnType<typeof vi.fn>
      ).mockResolvedValue(enabledSettings);
      mockSyncState({
        bootstrapState: 'verifying',
        contentFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      });

      const app = buildApp();
      const res = await request(app).get(
        '/vault.git/info/refs?service=git-upload-pack',
      );

      expect(res.status).toBe(503);
      expect(res.headers['retry-after']).toBe('60');
      expect(res.text).toContain('initialising (bootstrap in progress)');
    });

    it('returns 503 + Retry-After with the "bootstrap in progress" message during the first rebuild, before the format version is written', async () => {
      (
        vaultSettingsService.getSettings as ReturnType<typeof vi.fn>
      ).mockResolvedValue(enabledSettings);
      mockSyncState({ bootstrapState: 'verifying' });

      const app = buildApp();
      const res = await request(app).get(
        '/vault.git/info/refs?service=git-upload-pack',
      );

      expect(res.status).toBe(503);
      expect(res.headers['retry-after']).toBe('60');
      expect(res.text).toContain('initialising (bootstrap in progress)');
    });

    it('returns 503 with "initialisation failed" message when bootstrapState=failed', async () => {
      (
        vaultSettingsService.getSettings as ReturnType<typeof vi.fn>
      ).mockResolvedValue(enabledSettings);
      mockSyncState({
        bootstrapState: 'failed',
        contentFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      });

      const app = buildApp();
      const res = await request(app).get(
        '/vault.git/info/refs?service=git-upload-pack',
      );

      expect(res.status).toBe(503);
      expect(res.text).toContain('initialisation failed');
    });

    it('returns 503 without Retry-After when bootstrapState=failed', async () => {
      (
        vaultSettingsService.getSettings as ReturnType<typeof vi.fn>
      ).mockResolvedValue(enabledSettings);
      mockSyncState({
        bootstrapState: 'failed',
        contentFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      });

      const app = buildApp();
      const res = await request(app).get(
        '/vault.git/info/refs?service=git-upload-pack',
      );

      expect(res.status).toBe(503);
      expect(res.headers['retry-after']).toBeUndefined();
    });

    it('does not include page list or existence information in 503 body (req 1.5 security)', async () => {
      (
        vaultSettingsService.getSettings as ReturnType<typeof vi.fn>
      ).mockResolvedValue(enabledSettings);
      mockSyncState({
        bootstrapState: 'pending',
        contentFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      });

      const app = buildApp();
      const res = await request(app).get(
        '/vault.git/info/refs?service=git-upload-pack',
      );

      expect(res.status).toBe(503);
      // Must not expose page names, page paths, or existence information (req 1.5 security)
      // Note: admin UI paths like /admin/vault are allowed; only wiki page paths are restricted
      expect(res.text).not.toMatch(
        /page.*list|pages exist|\/wiki|page not found/i,
      );
    });
  });

  // -------------------------------------------------------------------------
  // Push rejection
  // -------------------------------------------------------------------------

  describe('ANY git-receive-pack', () => {
    it('returns 403 for GET git-receive-pack', async () => {
      const app = buildApp();
      const res = await request(app).get('/vault.git/git-receive-pack');

      expect(res.status).toBe(403);
      expect(res.text).toContain('read-only repository');
    });

    it('returns 403 for POST git-receive-pack', async () => {
      const app = buildApp();
      const res = await request(app).post('/vault.git/git-receive-pack');

      expect(res.status).toBe(403);
      expect(res.text).toContain('read-only repository');
    });
  });

  // -------------------------------------------------------------------------
  // Maintenance mode (req 11 — standard middleware applied to the gateway)
  // -------------------------------------------------------------------------

  describe('standard middleware chain: maintenance mode', () => {
    it('returns 503 when crowi.appService.isMaintenanceMode() is true (ForApi variant)', async () => {
      (
        vaultSettingsService.getSettings as ReturnType<typeof vi.fn>
      ).mockResolvedValue(enabledSettings);
      mockSyncStateDone();

      const crowi = buildCrowi({ isMaintenanceMode: true });

      const app = buildApp({ crowi, vaultPatAuth: authedAdapter('u') });
      const res = await request(app).get(
        '/vault.git/info/refs?service=git-upload-pack',
      );

      // ForApi variant returns a 503 (not an HTML render) — appropriate for git.
      expect(res.status).toBe(503);
      // The request must not have reached namespace computation / proxying.
      expect(resolveGroupIds).not.toHaveBeenCalled();
      expect(vaultManagerClient.composeView).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // Credential-less request via the REAL loginRequiredFactory (req 2.4 / 11)
  // -------------------------------------------------------------------------

  describe('standard middleware chain: request without a credential', () => {
    beforeEach(() => {
      (
        vaultSettingsService.getSettings as ReturnType<typeof vi.fn>
      ).mockResolvedValue(enabledSettings);
      // A request let through would get the 503 readiness answer, so a 401
      // shows it was refused before the gateway looked at its own state.
      mockSyncState({
        bootstrapState: 'pending',
        contentFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      });
    });

    it('GET /info/refs returns 401 + WWW-Authenticate before any namespace or view work', async () => {
      const createActivity = vi.fn().mockResolvedValue(undefined);
      const app = buildApp({
        crowi: buildCrowi(),
        vaultPatAuth: noCredentialAdapter,
        createActivity,
      });

      const res = await request(app).get(
        '/vault.git/info/refs?service=git-upload-pack',
      );

      expect(res.status).toBe(401);
      expect(res.headers['www-authenticate']).toBe('Basic realm="GROWI Vault"');
      expect(resolveGroupIds).not.toHaveBeenCalled();
      expect(vaultManagerClient.composeView).not.toHaveBeenCalled();
      expect(vaultManagerClient.proxyGitRequest).not.toHaveBeenCalled();
      expect(createActivity).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          action: 'VAULT_AUTH_FAILURE',
          endpoint: '/vault.git/info/refs?service=git-upload-pack',
        }),
      );
    });

    it('POST /git-upload-pack returns 401 + WWW-Authenticate before any namespace or view work', async () => {
      const createActivity = vi.fn().mockResolvedValue(undefined);
      const app = buildApp({
        crowi: buildCrowi(),
        vaultPatAuth: noCredentialAdapter,
        createActivity,
      });

      const res = await request(app)
        .post('/vault.git/git-upload-pack')
        .set('Content-Type', 'application/x-git-upload-pack-request')
        .send(Buffer.from('0011want abc\n0000'));

      expect(res.status).toBe(401);
      expect(res.headers['www-authenticate']).toBe('Basic realm="GROWI Vault"');
      expect(resolveGroupIds).not.toHaveBeenCalled();
      expect(vaultManagerClient.composeView).not.toHaveBeenCalled();
      expect(vaultManagerClient.proxyGitRequest).not.toHaveBeenCalled();
      expect(createActivity).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          action: 'VAULT_AUTH_FAILURE',
          endpoint: '/vault.git/git-upload-pack',
        }),
      );
    });

    it('refuses a logged-in session without a PAT (req 2.7)', async () => {
      mockSyncStateDone();
      const app = express();
      // Stands in for express-session + passport, which run before the
      // gateway and set req.user from a session cookie.
      app.use((req, _res, next) => {
        Object.assign(req, {
          user: { _id: 'session-user', status: UserStatus.STATUS_ACTIVE },
        });
        next();
      });
      app.use(
        '/vault.git',
        createVaultGatewayRouter({ crowi: buildCrowi() }), // real credential adapter
      );

      const res = await request(app).get(
        '/vault.git/info/refs?service=git-upload-pack',
      );

      expect(res.status).toBe(401);
      expect(res.headers['www-authenticate']).toBe('Basic realm="GROWI Vault"');
      expect(resolveGroupIds).not.toHaveBeenCalled();
      expect(vaultManagerClient.proxyGitRequest).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // Unknown service parameter (auth passes first via authed adapter)
  // -------------------------------------------------------------------------

  describe('GET /info/refs with non-upload-pack service', () => {
    it('returns 400', async () => {
      (
        vaultSettingsService.getSettings as ReturnType<typeof vi.fn>
      ).mockResolvedValue(enabledSettings);
      mockSyncStateDone();

      const crowi = buildCrowi();
      const app = buildApp({ crowi, vaultPatAuth: authedAdapter('user1') });
      const res = await request(app).get(
        '/vault.git/info/refs?service=git-receive-pack',
      );

      expect(res.status).toBe(400);
    });
  });

  // -------------------------------------------------------------------------
  // Happy path: normal clone sequence (authenticated)
  // -------------------------------------------------------------------------

  describe('successful clone sequence', () => {
    const mockUserId = 'user-abc';
    const mockViewRef = 'user-abc-view';
    const mockGroupIds = ['eng'];

    beforeEach(() => {
      (
        vaultSettingsService.getSettings as ReturnType<typeof vi.fn>
      ).mockResolvedValue(enabledSettings);
      mockSyncStateDone();
      vi.mocked(resolveGroupIds).mockResolvedValue(mockGroupIds);
      (
        vaultManagerClient.composeView as ReturnType<typeof vi.fn>
      ).mockResolvedValue({
        viewRef: mockViewRef,
        commitOid: 'abc123',
      });
    });

    it('GET /info/refs calls composeView and proxyGitRequest, returns 200', async () => {
      (
        vaultManagerClient.proxyGitRequest as ReturnType<typeof vi.fn>
      ).mockResolvedValue(
        makeProxyOkResponse('application/x-git-upload-pack-advertisement'),
      );

      const crowi = buildCrowi();
      const createActivity = vi.fn().mockResolvedValue(undefined);

      const app = buildApp({
        crowi,
        vaultPatAuth: authedAdapter(mockUserId),
        createActivity,
      });
      const res = await request(app).get(
        '/vault.git/info/refs?service=git-upload-pack',
      );

      expect(res.status).toBe(200);
      expect(vaultManagerClient.composeView).toHaveBeenCalledWith({
        reader: { userId: mockUserId, groupIds: mockGroupIds },
        expectedFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      });
      expect(vaultManagerClient.proxyGitRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'GET',
          path: '/internal/git/info/refs',
          viewRef: mockViewRef,
        }),
      );
      expect(createActivity).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'VAULT_CLONE_PREPARE' }),
      );
    });

    it('POST /git-upload-pack calls composeView and proxyGitRequest, returns 200', async () => {
      (
        vaultManagerClient.proxyGitRequest as ReturnType<typeof vi.fn>
      ).mockResolvedValue(
        makeProxyOkResponse('application/x-git-upload-pack-result'),
      );

      const crowi = buildCrowi();
      const createActivity = vi.fn().mockResolvedValue(undefined);

      const app = buildApp({
        crowi,
        vaultPatAuth: authedAdapter(mockUserId),
        createActivity,
      });
      const res = await request(app)
        .post('/vault.git/git-upload-pack')
        .set('Content-Type', 'application/x-git-upload-pack-request')
        .send(Buffer.from('0011want abc\n0000'));

      expect(res.status).toBe(200);
      expect(vaultManagerClient.composeView).toHaveBeenCalledWith({
        reader: { userId: mockUserId, groupIds: mockGroupIds },
        expectedFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      });
      expect(vaultManagerClient.proxyGitRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'POST',
          path: '/internal/git/git-upload-pack',
          viewRef: mockViewRef,
        }),
      );
      expect(createActivity).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'VAULT_CLONE_COMPLETE' }),
      );
    });
  });

  // -------------------------------------------------------------------------
  // crowi omitted (as the vault E2E fixture mounts it): only the credential
  // adapter runs in front of the handlers
  // -------------------------------------------------------------------------

  describe('when crowi is omitted (no maintenance / loginRequired middleware)', () => {
    it('refuses a request without a credential with 401 and never reaches namespace computation', async () => {
      (
        vaultSettingsService.getSettings as ReturnType<typeof vi.fn>
      ).mockResolvedValue(enabledSettings);
      mockSyncStateDone();
      const createActivity = vi.fn().mockResolvedValue(undefined);

      const app = buildApp({
        vaultPatAuth: noCredentialAdapter,
        createActivity,
      });
      const infoRefs = await request(app).get(
        '/vault.git/info/refs?service=git-upload-pack',
      );
      const uploadPack = await request(app)
        .post('/vault.git/git-upload-pack')
        .set('Content-Type', 'application/x-git-upload-pack-request')
        .send(Buffer.from('0011want abc\n0000'));

      for (const res of [infoRefs, uploadPack]) {
        expect(res.status).toBe(401);
        expect(res.headers['www-authenticate']).toBe(
          'Basic realm="GROWI Vault"',
        );
      }
      expect(resolveGroupIds).not.toHaveBeenCalled();
      expect(vaultManagerClient.composeView).not.toHaveBeenCalled();
      expect(vaultManagerClient.proxyGitRequest).not.toHaveBeenCalled();
      expect(createActivity.mock.calls).toEqual(
        [
          '/vault.git/info/refs?service=git-upload-pack',
          '/vault.git/git-upload-pack',
        ].map((endpoint) => [
          expect.objectContaining({ action: 'VAULT_AUTH_FAILURE', endpoint }),
        ]),
      );
    });

    it('GET /info/refs proceeds without maintenance/loginRequired when crowi is not provided', async () => {
      (
        vaultSettingsService.getSettings as ReturnType<typeof vi.fn>
      ).mockResolvedValue(enabledSettings);
      mockSyncStateDone();
      vi.mocked(resolveGroupIds).mockResolvedValue(['eng']);
      (
        vaultManagerClient.composeView as ReturnType<typeof vi.fn>
      ).mockResolvedValue({ viewRef: 'v', commitOid: 'abc' });
      (
        vaultManagerClient.proxyGitRequest as ReturnType<typeof vi.fn>
      ).mockResolvedValue(
        makeProxyOkResponse('application/x-git-upload-pack-advertisement'),
      );

      // No crowi → no maintenance/loginRequired; the authed adapter resolves a user.
      const app = buildApp({ vaultPatAuth: authedAdapter('user-x') });
      const res = await request(app).get(
        '/vault.git/info/refs?service=git-upload-pack',
      );

      expect(res.status).toBe(200);
      expect(vaultManagerClient.composeView).toHaveBeenCalledWith({
        reader: { userId: 'user-x', groupIds: ['eng'] },
        expectedFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      });
    });
  });

  // -------------------------------------------------------------------------
  // Content format version gate and compose-view version failures
  // -------------------------------------------------------------------------

  describe('content format version', () => {
    beforeEach(() => {
      (
        vaultSettingsService.getSettings as ReturnType<typeof vi.fn>
      ).mockResolvedValue(enabledSettings);
      vi.mocked(resolveGroupIds).mockResolvedValue([]);
    });

    it.each([
      ['an older version', VAULT_PLACEMENT_FORMAT_VERSION - 1],
      ['no version', null],
    ])('returns 503 telling the admin to rebuild when the content has %s', async (_, contentFormatVersion) => {
      mockSyncState({ bootstrapState: 'done', contentFormatVersion });

      const app = buildApp({ vaultPatAuth: authedAdapter('user-x') });
      const res = await request(app).get(
        '/vault.git/info/refs?service=git-upload-pack',
      );

      expect(res.status).toBe(503);
      expect(res.text).toContain('rebuilt');
      expect(res.text).not.toContain('incompatible vault-manager');
      expect(vaultManagerClient.composeView).not.toHaveBeenCalled();
    });

    it('answers a rebuild-required POST git-upload-pack with 503 too', async () => {
      mockSyncState({ bootstrapState: 'done', contentFormatVersion: null });

      const app = buildApp({ vaultPatAuth: authedAdapter('user-x') });
      const res = await request(app).post('/vault.git/git-upload-pack');

      expect(res.status).toBe(503);
      expect(res.text).toContain('rebuilt');
    });

    describe('when vault-manager rejects the compose request', () => {
      beforeEach(() => {
        mockSyncStateDone();
      });

      const expectVersionMismatch = async (failure: Error) => {
        vi.mocked(vaultManagerClient.composeView).mockRejectedValue(failure);

        const app = buildApp({ vaultPatAuth: authedAdapter('user-x') });
        const res = await request(app).get(
          '/vault.git/info/refs?service=git-upload-pack',
        );

        expect(res.status).toBe(503);
        expect(res.text).toContain('incompatible vault-manager version');
        expect(vaultManagerClient.proxyGitRequest).not.toHaveBeenCalled();
      };

      it('maps a 409 (format version mismatch) to a version-mismatch 503', async () => {
        await expectVersionMismatch(
          new VaultManagerHttpError('mismatch', 409, 'format version mismatch'),
        );
      });

      it('maps a plain 400 (a manager that does not understand the request) to a version-mismatch 503', async () => {
        await expectVersionMismatch(
          new VaultManagerHttpError('bad request', 400, ''),
        );
      });

      it('maps the same failures on POST git-upload-pack', async () => {
        vi.mocked(vaultManagerClient.composeView).mockRejectedValue(
          new VaultManagerHttpError('mismatch', 409, 'format version mismatch'),
        );

        const app = buildApp({ vaultPatAuth: authedAdapter('user-x') });
        const res = await request(app).post('/vault.git/git-upload-pack');

        expect(res.status).toBe(503);
        expect(res.text).toContain('incompatible vault-manager version');
      });

      it('maps vault-manager 503 (content being rebuilt) to a rebuild 503', async () => {
        vi.mocked(vaultManagerClient.composeView).mockRejectedValue(
          new VaultManagerHttpError('rebuilding', 503, 'being rebuilt'),
        );

        const app = buildApp({ vaultPatAuth: authedAdapter('user-x') });
        const res = await request(app).get(
          '/vault.git/info/refs?service=git-upload-pack',
        );

        expect(res.status).toBe(503);
        expect(res.text).toContain('rebuilt');
      });

      it('keeps other upstream failures as 502', async () => {
        vi.mocked(vaultManagerClient.composeView).mockRejectedValue(
          new VaultManagerHttpError('boom', 500, 'internal'),
        );

        const app = buildApp({ vaultPatAuth: authedAdapter('user-x') });
        const res = await request(app).get(
          '/vault.git/info/refs?service=git-upload-pack',
        );

        expect(res.status).toBe(502);
      });
    });
  });

  // -------------------------------------------------------------------------
  // Unknown paths
  // -------------------------------------------------------------------------

  describe('unknown /vault.git/* paths', () => {
    it('returns 404 for GET /HEAD', async () => {
      const app = buildApp();
      const res = await request(app).get('/vault.git/HEAD');

      expect(res.status).toBe(404);
    });

    it('returns 404 for GET /objects/info/packs', async () => {
      const app = buildApp();
      const res = await request(app).get('/vault.git/objects/info/packs');

      expect(res.status).toBe(404);
    });
  });
});
