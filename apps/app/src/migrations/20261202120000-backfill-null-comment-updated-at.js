import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

const logger = loggerFactory('growi:migrate:backfill-null-comment-updated-at');

/**
 * Fill `comments.updatedAt` that is null or missing with the comment's
 * `createdAt`.
 *
 * WHY: comments got timestamps only in v3.5.13, without a backfill, so a
 * comment created before that and never edited has no `updatedAt`. Prisma
 * declares it as a non-nullable `DateTime` and throws P2032 whenever it reads
 * such a comment, which breaks the comment list of the page it belongs to.
 *
 * A comment that was never edited has `updatedAt` equal to `createdAt`, so the
 * filled value is the one it would have had. `{ updatedAt: null }` matches
 * both a null and a missing field. Idempotent.
 */
export async function up() {
  logger.info('Apply migration: backfill null comments.updatedAt');

  const result = await prisma.$runCommandRaw({
    update: 'comments',
    updates: [
      {
        q: { updatedAt: null },
        u: [{ $set: { updatedAt: '$createdAt' } }],
        multi: true,
      },
    ],
  });

  // $runCommandRaw returns per-document failures in the reply (ok: 1) instead
  // of throwing; fail so migrate-mongo does not record this as applied.
  if (result.writeErrors != null || result.writeConcernError != null) {
    throw new Error(
      `Failed to backfill comments.updatedAt: ${JSON.stringify(result)}`,
    );
  }

  logger.info('Migration has successfully applied', { result });
}

export async function down() {
  // Irreversible: whether updatedAt was null or missing before is not
  // recorded, and restoring either would make the comment unreadable again.
}
