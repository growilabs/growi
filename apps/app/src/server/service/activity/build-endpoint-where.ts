import { escapeStringForMongoRegex } from '@growi/core/dist/utils';

import type { Prisma } from '~/generated/prisma/client';

// Prisma passes `startsWith` to MongoDB as an unescaped regex, so the path
// must be escaped here; see .claude/rules/mongodb-regex.md.
export function buildEndpointWhere(
  paths: readonly string[],
): Prisma.activitiesWhereInput {
  return {
    OR: [
      { endpoint: { in: [...paths] } },
      ...paths.map((path) => ({
        endpoint: { startsWith: `${escapeStringForMongoRegex(path)}\\?` },
      })),
    ],
  };
}
