import { prisma } from '~/utils/prisma';

import type {
  ReviewRequestNotificationSnapshot,
  ReviewResultNotificationSnapshot,
} from '../../interfaces';

type ReviewNotificationKind =
  | ReviewRequestNotificationSnapshot['kind']
  | ReviewResultNotificationSnapshot['kind'];

const kindOf = (snapshot: string | null): unknown => {
  assert(snapshot != null);
  const parsed: unknown = JSON.parse(snapshot);
  return parsed != null && typeof parsed === 'object' && 'kind' in parsed
    ? parsed.kind
    : undefined;
};

// Notifications are told apart by snapshot kind, not by action (see
// research.md's notification action Decision).
export const findReviewNotifications = async (
  kind: ReviewNotificationKind,
  where: { readonly target: string; readonly user?: string },
) =>
  (
    await prisma.inappnotifications.findMany({
      where: { target: where.target, userId: where.user },
      orderBy: { id: 'asc' },
    })
  ).filter((n) => kindOf(n.snapshot) === kind);
