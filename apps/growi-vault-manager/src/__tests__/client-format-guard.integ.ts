/**
 * Integration test that ClientFormatGuard is wired on the endpoints apps/app
 * calls and not on the maintenance routes, against the in-process server.
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 */

import {
  VAULT_CLIENT_FORMAT_HEADER,
  VAULT_PLACEMENT_FORMAT_VERSION,
} from '@growi/core/dist/interfaces/vault';
import { describe, expect, it } from 'vitest';

const BASE_URL = process.env.VAULT_MANAGER_BASE_URL as string;
const AUTH = {
  Authorization: `Bearer ${process.env.VAULT_MANAGER_INTERNAL_SECRET}`,
};

const GUARDED = [
  { name: 'compose-view', method: 'POST', path: '/internal/compose-view' },
  {
    name: 'git info/refs',
    method: 'GET',
    path: '/internal/git/info/refs?service=git-upload-pack',
  },
  {
    name: 'git-upload-pack',
    method: 'POST',
    path: '/internal/git/git-upload-pack',
  },
  { name: 'storage-stats', method: 'GET', path: '/internal/storage-stats' },
] as const;

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'ClientFormatGuard wiring (integration)',
  () => {
    describe.each(GUARDED)('$name', ({ method, path }) => {
      it('refuses an authenticated request without the header, explaining the version pairing', async () => {
        const res = await fetch(`${BASE_URL}${path}`, {
          method,
          headers: AUTH,
        });

        expect(res.status).toBe(409);
        const { message } = (await res.json()) as { message: string };
        expect(message).toContain('GROWI v8.1 or later');
        expect(message).toContain('vault-manager 1.x');
      });

      it('refuses a request whose header carries another format version', async () => {
        const res = await fetch(`${BASE_URL}${path}`, {
          method,
          headers: {
            ...AUTH,
            [VAULT_CLIENT_FORMAT_HEADER]: String(
              VAULT_PLACEMENT_FORMAT_VERSION + 1,
            ),
          },
        });

        expect(res.status).toBe(409);
        const { message } = (await res.json()) as { message: string };
        expect(message).toContain('format version mismatch');
      });

      it('answers 401, not 409, when the secret is missing', async () => {
        const res = await fetch(`${BASE_URL}${path}`, { method });

        expect(res.status).toBe(401);
      });
    });

    it('does not apply the guard to the maintenance routes', async () => {
      const res = await fetch(`${BASE_URL}/internal/maintenance/trigger-gc`, {
        method: 'POST',
        headers: AUTH,
      });

      expect(res.status).not.toBe(409);
      expect(res.status).not.toBe(401);
    });
  },
);
