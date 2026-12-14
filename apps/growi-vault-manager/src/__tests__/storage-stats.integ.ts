/**
 * Integration test for GET /internal/storage-stats against the in-process
 * test server and a real MongoDB.
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 */

import {
  VAULT_CLIENT_FORMAT_HEADER,
  VAULT_PLACEMENT_FORMAT_VERSION,
} from '@growi/core/dist/interfaces/vault';
import mongoose from 'mongoose';
import { describe, expect, it } from 'vitest';

import { VaultInstructionModel } from '../models/vault-instruction.js';
import { restartIntegServer } from './setup/integ-server.js';

const BASE_URL = process.env.VAULT_MANAGER_BASE_URL as string;
const AUTH_HEADER = `Bearer ${process.env.VAULT_MANAGER_INTERNAL_SECRET}`;

/** The header apps/app attaches to authenticated requests (the guard refuses requests without it). */
const FORMAT_VERSION = String(VAULT_PLACEMENT_FORMAT_VERSION);

async function withInstructionCollection(
  work: (model: typeof VaultInstructionModel) => Promise<void>,
): Promise<void> {
  await mongoose.connect(process.env.MONGO_URI as string);
  try {
    await VaultInstructionModel.init();
    await work(VaultInstructionModel);
  } finally {
    await mongoose.disconnect();
  }
}

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'GET /internal/storage-stats (integration)',
  () => {
    it('reports one retained abandoned instruction as abandonedInstructionCount', async () => {
      // Restart so the seeded document exists before the server's startup replay.
      await restartIntegServer(async () => {
        await withInstructionCollection(async (model) => {
          await model.deleteMany({});
          await model.collection.insertOne({
            op: 'place-pages',
            payload: { pageIds: [] },
            issuedAt: new Date(),
            processedAt: null,
            attempts: 5,
            lastError: 'boom',
            // Recent, so the 30-day TTL cannot remove it during the test.
            abandonedAt: new Date(Date.now() - 60_000),
          });
        });
      });

      const response = await fetch(`${BASE_URL}/internal/storage-stats`, {
        headers: {
          Authorization: AUTH_HEADER,
          [VAULT_CLIENT_FORMAT_HEADER]: FORMAT_VERSION,
        },
      });
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.abandonedInstructionCount).toBe(1);
      expect(body).not.toHaveProperty('stuckInstructionCount');
    });
  },
);
