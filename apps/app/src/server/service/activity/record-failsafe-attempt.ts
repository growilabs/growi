import { Prisma } from '~/generated/prisma/client';
import { SupportedAction } from '~/interfaces/activity';
import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

import type { PendingActivityContext } from './pending-activity-context';

const logger = loggerFactory('growi:service:activity:record-failsafe-attempt');

/**
 * Whether `err` means this same request's attempt row already exists: a
 * duplicate key on the primary key (`_id_`), i.e. settle created the real-action
 * row under the pre-minted id. A duplicate on any other index is a different
 * problem and must not be mistaken for it.
 */
function isDuplicateOfThisRequest(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError &&
    err.code === 'P2002' &&
    String(err.meta?.target) === '_id_'
  );
}

/**
 * Create exactly one ACTION_UNSETTLED "attempt was made" row for a request
 * that ended in failure or interruption before record-eligibility could be
 * determined (called only by registerFailsafeFinalizer, after it has
 * already decided the request failed/aborted).
 *
 * No pre-read: the pre-minted `activityId` is the row's primary key, so if
 * settle already created the real-action row for this id, `create` fails
 * with a duplicate-key error on `_id_` (Prisma P2002, pinned against the real
 * DB in record-failsafe-attempt.integ.ts). Only that error is swallowed
 * silently; every other failure, including P2002 on another index, is logged.
 *
 * Best-effort: never rejects -- the request is already ending, and a failed
 * audit write must not affect it.
 *
 * Requirements: 4.1, 4.2, 4.3, 4.7, 4.8, 4.9
 */
export async function recordFailsafeAttempt(
  activityId: string,
  context: PendingActivityContext,
): Promise<void> {
  try {
    await prisma.activities.createByParameters({
      id: activityId,
      action: SupportedAction.ACTION_UNSETTLED,
      ip: context.ip,
      endpoint: context.endpoint,
      createdAt: context.createdAt,
      // Map context onto the shape createByParameters actually consumes
      // (models/activity.ts): operator id -> `user`, operator name ->
      // `snapshot.username` -- never top-level `userId`/`username`
      // (Implementation Note 2; a stray top-level `username` makes Prisma
      // `create` throw, since `activities` has no such column).
      user: context.userId,
      snapshot: { username: context.username },
    });
  } catch (err) {
    if (isDuplicateOfThisRequest(err)) {
      return;
    }
    logger.error(
      { activityId, endpoint: context.endpoint, err },
      'Failed to record failsafe attempt',
    );
  }
}
