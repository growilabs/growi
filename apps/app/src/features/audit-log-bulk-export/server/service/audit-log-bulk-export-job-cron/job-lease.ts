import type { Prisma } from '~/generated/prisma/client';
import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

import { AuditLogBulkExportJobLeaseLostError } from './errors';

const logger = loggerFactory('growi:service:audit-log-export-job-cron:lease');

export interface JobLease {
  /** Aborted once another run took the job, or the job was restarted or deleted. */
  readonly signal: AbortSignal;
  /** Rejects, without writing anything, when the lease is lost. */
  update(
    data?: Prisma.auditlogbulkexportjobsUncheckedUpdateManyInput,
  ): Promise<void>;
  stopExtending(): void;
}

/**
 * Keeps an already claimed job until stopExtending() is called.
 */
export const holdJobLease = (
  jobId: string,
  token: string,
  extendIntervalMs: number,
): JobLease => {
  const abortController = new AbortController();
  // One write at a time: parallel writes to one document conflict in MongoDB.
  let lastWrite: Promise<void> = Promise.resolve();

  const update: JobLease['update'] = (data) => {
    const write = async () => {
      const isHeld = await prisma.auditlogbulkexportjobs.updateAsHolder(
        jobId,
        token,
        new Date(),
        data,
      );
      if (!isHeld) {
        const err = new AuditLogBulkExportJobLeaseLostError();
        abortController.abort(err);
        throw err;
      }
    };
    lastWrite = lastWrite.then(write, write);
    return lastWrite;
  };

  const timer = setInterval(() => {
    update().catch((err) => {
      if (err instanceof AuditLogBulkExportJobLeaseLostError) {
        clearInterval(timer);
        return;
      }
      // The lease outlives a few failures; the next interval tries again.
      logger.warn({ err, jobId }, 'Failed to extend the lease');
    });
  }, extendIntervalMs);

  return {
    signal: abortController.signal,
    update,
    stopExtending: () => clearInterval(timer),
  };
};
