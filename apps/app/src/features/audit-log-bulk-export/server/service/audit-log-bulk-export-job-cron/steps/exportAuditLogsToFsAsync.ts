import fs from 'node:fs';
import path from 'node:path';

import type { auditlogbulkexportjobs, Prisma } from '~/generated/prisma/client';
import { type PrismaClient, prisma } from '~/utils/prisma';

import type { IAuditLogBulkExportJobCronService } from '..';
import { exportActivityCursor } from './activity-export-cursor';

/** A row streamed from exportActivityCursor (extended client: has computed _id/__v). */
type ExportedActivityRow = Awaited<
  ReturnType<PrismaClient['activities']['findMany']>
>[number];

/**
 * Export the audit logs that match the job's filters to JSON files in `outputDir`.
 *
 * @returns the number of exported logs
 */
export async function exportAuditLogsToFsAsync(
  this: IAuditLogBulkExportJobCronService,
  job: auditlogbulkexportjobs,
  outputDir: string,
  signal: AbortSignal,
): Promise<number> {
  const { filters } = job;

  // Build Prisma where filter from user-defined filters
  const where: Prisma.activitiesWhereInput = {};

  if (filters.actions.length > 0) {
    where.action = { in: filters.actions };
  }
  if (filters.dateFrom || filters.dateTo) {
    const createdAt: Prisma.DateTimeFilter<'activities'> = {};
    if (filters.dateFrom) {
      createdAt.gte = new Date(filters.dateFrom);
    }
    if (filters.dateTo) {
      createdAt.lte = new Date(filters.dateTo);
    }
    where.createdAt = createdAt;
  }
  // Match the recorded username like the audit log list does, so that the logs
  // of users who no longer exist can be exported.
  if (filters.usernames.length > 0) {
    where.snapshot = { is: { username: { in: filters.usernames } } };
  }

  await fs.promises.mkdir(outputDir, { recursive: true });

  let buffer: Array<ExportedActivityRow & { user?: string }> = [];
  let fileIndex = 0;
  let totalExportedCount = 0;
  const flush = async () => {
    const fileName = `audit-logs-${job.id}-${String(fileIndex).padStart(2, '0')}.json`;
    await fs.promises.writeFile(
      path.join(outputDir, fileName),
      JSON.stringify(buffer, null, 2),
    );
    totalExportedCount += buffer.length;
    buffer = [];
    fileIndex++;
  };

  for await (const log of exportActivityCursor(
    prisma,
    where,
    this.pageBatchSize,
  )) {
    signal.throwIfAborted();
    // Prisma maps the DB field "user" to the `userId` scalar; exported
    // audit-log JSON must keep the legacy `user` key (the Mongoose export
    // shape), so restore it here. `undefined` keeps the key absent for
    // legacy documents that never had a user.
    buffer.push({ ...log, user: log.userId ?? undefined });
    if (buffer.length >= this.maxLogsPerFile) {
      await flush();
    }
  }
  if (buffer.length > 0) {
    await flush();
  }
  return totalExportedCount;
}
