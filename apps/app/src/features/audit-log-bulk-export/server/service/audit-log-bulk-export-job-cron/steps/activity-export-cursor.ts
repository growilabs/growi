import type { Prisma } from '~/generated/prisma/client';
import type { PrismaClient } from '~/utils/prisma';

/**
 * The subset of `activitiesWhereInput` carried by the cursor executor.
 *
 * The caller provides the base filter; the executor merges `id.gt` internally on
 * every iteration, so this type omits `id`.
 */
export type ActivityCursorWhere = Omit<Prisma.activitiesWhereInput, 'id'>;

/**
 * Async generator that streams all `activities` documents matching `where` in
 * ascending `id` order, one batch at a time.
 *
 * Design (確定3):
 *   - Each iteration calls `prisma.activities.findMany({ where: { ...where,
 *     id: { gt: lastId } }, orderBy: { id: 'asc' }, take: batchSize })`.
 *   - `lastId` advances to the `id` of the last doc in each batch.
 *   - Terminates when a batch is empty (no more documents).
 *   - Constant memory: one batch is held at a time.
 *
 * @param prisma      - Prisma client instance (injected; executor owns no singleton).
 * @param where       - Base filter. Must not include `id`.
 * @param batchSize   - Number of docs to fetch per findMany call.
 */
export async function* exportActivityCursor(
  prisma: PrismaClient,
  where: ActivityCursorWhere,
  batchSize: number,
): AsyncIterable<
  Awaited<ReturnType<PrismaClient['activities']['findMany']>>[number]
> {
  let lastId: string | undefined;

  while (true) {
    // Omit the constraint for the first batch
    const resolvedWhere: Prisma.activitiesWhereInput =
      lastId != null ? { ...where, id: { gt: lastId } } : { ...where };

    const batch = await prisma.activities.findMany({
      where: resolvedWhere,
      orderBy: { id: 'asc' },
      take: batchSize,
    });

    if (batch.length === 0) {
      break;
    }

    for (const doc of batch) {
      yield doc;
    }

    // Advance the cursor to the last document's id
    lastId = batch[batch.length - 1].id;
  }
}
