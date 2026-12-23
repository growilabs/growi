import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

const logger = loggerFactory(
  'growi:migrate:remove-unnamed-rules-from-inappnotificationsettings',
);

/**
 * Remove `inappnotificationsettings.subscribeRules` elements that have no
 * `name` (missing or null).
 *
 * WHY: `name` is a non-nullable `String` in the Prisma composite type, so one
 * such element makes every read of that user's settings throw P2032. The
 * Mongoose schema declared `require: true` (a typo, not enforced) until
 * 2022-05, so legacy data may hold them. A rule without a name never matched
 * any rule lookup, so removing it changes no behavior. Idempotent.
 */
export async function up() {
  logger.info(
    'Apply migration: remove unnamed rules from inappnotificationsettings',
  );

  const result = await prisma.$runCommandRaw({
    update: 'inappnotificationsettings',
    updates: [
      {
        q: { subscribeRules: { $elemMatch: { name: null } } },
        u: { $pull: { subscribeRules: { name: null } }, $inc: { __v: 1 } },
        multi: true,
      },
    ],
  });

  // $runCommandRaw returns per-document failures in the reply (ok: 1) instead
  // of throwing; fail so migrate-mongo does not record this as applied.
  if (result.writeErrors != null || result.writeConcernError != null) {
    throw new Error(
      `Failed to remove unnamed rules from inappnotificationsettings: ${JSON.stringify(result)}`,
    );
  }

  logger.info('Migration has successfully applied', { result });
}

export async function down() {
  // Irreversible: the removed rules had no name, so they never took effect
  // and there is nothing meaningful to restore. Intentionally a no-op.
}
