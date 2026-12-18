import type { Document, Model } from 'mongoose';
import { Schema } from 'mongoose';

import { getOrCreateModel } from '~/server/util/mongoose-utils';
import loggerFactory from '~/utils/logger';

const logger = loggerFactory(
  'growi:features:auditlog-es-sync:models:auditlog-es-write-pause',
);

const PAUSE_KEY = 'auditlogs';

// How often a held change-stream batch re-checks the pause.
export const WRITE_PAUSE_POLL_INTERVAL_MS = 200;

// Wait after pausing, so a bulk request that read "not paused" just before the pause
// was set has landed before the index is dropped. Must exceed the poll interval plus
// one ES bulk round trip.
const WRITE_PAUSE_DRAIN_MS = 2000;

// The pause expires on its own, so a rebuilding process that dies mid-pause cannot
// stall ES sync in every process. Must cover one index drop and recreate. A held batch
// counts toward the retry gap window-ttl.ts budgets for, so raising this eats that margin.
const WRITE_PAUSE_TTL_MS = 60_000;

interface AuditlogEsWritePauseDocument extends Document {
  key: string;
  expiresAt: Date;
}

interface AuditlogEsWritePauseModel
  extends Model<AuditlogEsWritePauseDocument> {}

const schema = new Schema<
  AuditlogEsWritePauseDocument,
  AuditlogEsWritePauseModel
>({
  key: { type: String, required: true, unique: true },
  // TTL deletion only cleans up; isPaused checks expiresAt itself, since the TTL
  // monitor runs about once a minute.
  expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
});

const WritePause = getOrCreateModel<
  AuditlogEsWritePauseDocument,
  AuditlogEsWritePauseModel
>('AuditlogEsWritePause', schema);

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

// Shared across GROWI processes: every process runs its own change-stream consumer,
// while a rebuild runs in only one of them.
export const AuditlogEsWritePause = {
  async pause(ttlMs: number = WRITE_PAUSE_TTL_MS): Promise<void> {
    await WritePause.updateOne(
      { key: PAUSE_KEY },
      { $set: { expiresAt: new Date(Date.now() + ttlMs) } },
      { upsert: true },
    );
  },

  async pauseAndDrain(): Promise<void> {
    await this.pause();
    await sleep(WRITE_PAUSE_DRAIN_MS);
  },

  // Never throws: the pause expires on its own, so a failed release only delays
  // live writes until then.
  async release(): Promise<void> {
    try {
      await WritePause.deleteOne({ key: PAUSE_KEY });
    } catch (err) {
      logger.error(
        { err },
        'Failed to release the auditlog write pause; it expires on its own.',
      );
    }
  },

  // Fails open, like AuditlogEsSyncStatus.isUnsynced: a read error lets writes
  // through rather than holding every batch on a MongoDB hiccup.
  async isPaused(): Promise<boolean> {
    try {
      const doc = await WritePause.exists({
        key: PAUSE_KEY,
        expiresAt: { $gt: new Date() },
      });
      return doc != null;
    } catch (err) {
      logger.error({ err }, 'Failed to read the auditlog write pause.');
      return false;
    }
  },
};
