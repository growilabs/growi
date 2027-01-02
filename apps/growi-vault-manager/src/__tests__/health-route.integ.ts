/**
 * Integration test for GET /health over HTTP against the in-process server,
 * so the route that answers it is the one the controller spec describes.
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 */

import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';
import { describe, expect, it } from 'vitest';

const BASE_URL = process.env.VAULT_MANAGER_BASE_URL as string;

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'GET /health (integration)',
  () => {
    it('answers with the format version, the format state and the retry state, without credentials', async () => {
      const res = await fetch(`${BASE_URL}/health`);

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        status: 'ok',
        formatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
        formatState: expect.stringMatching(/^(ready|rebuild-required)$/),
        applyRetry: null,
      });
    });
  },
);
