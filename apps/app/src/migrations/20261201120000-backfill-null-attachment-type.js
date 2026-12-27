import { AttachmentType } from '~/server/interfaces/attachment';
import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

const logger = loggerFactory('growi:migrate:backfill-null-attachment-type');

/**
 * Fill `attachments.attachmentType` where it is null or missing.
 *
 * WHY: `attachmentType` is a non-nullable `String` in the Prisma schema, so
 * reading such an attachment throws P2032 ("Error converting field
 * "attachmentType" of expected non-nullable type "String", found incompatible
 * value of "null"") and the attachment can no longer be served. The earlier
 * backfill (20220613064207-add-attachment-type-to-existing-attachments) only
 * matched `$exists: false`, so attachments holding an explicit null were never
 * filled, and Mongoose kept reading them without complaint.
 *
 * `{ attachmentType: null }` matches both a null and a missing field. The type
 * is decided by the same rule as the earlier backfill. Idempotent.
 */
export async function up() {
  logger.info('Apply migration: backfill null attachments.attachmentType');

  const result = await prisma.$runCommandRaw({
    update: 'attachments',
    updates: [
      {
        q: { attachmentType: null, page: { $ne: null } },
        u: { $set: { attachmentType: AttachmentType.WIKI_PAGE } },
        multi: true,
      },
      {
        q: { attachmentType: null, page: null },
        u: { $set: { attachmentType: AttachmentType.PROFILE_IMAGE } },
        multi: true,
      },
    ],
  });

  // $runCommandRaw returns per-document failures in the reply (ok: 1) instead
  // of throwing; fail so migrate-mongo does not record this as applied.
  if (result.writeErrors != null || result.writeConcernError != null) {
    throw new Error(
      `Failed to backfill attachments.attachmentType: ${JSON.stringify(result)}`,
    );
  }

  logger.info('Migration has successfully applied', { result });
}

export async function down() {
  // Irreversible: whether a value was null or missing before is not recorded,
  // and restoring either would make the attachment unreadable again.
}
