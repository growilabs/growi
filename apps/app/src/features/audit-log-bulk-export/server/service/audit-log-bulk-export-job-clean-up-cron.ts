import type { auditlogbulkexportjobs } from '~/generated/prisma/client';
import type Crowi from '~/server/crowi';
import { configManager } from '~/server/service/config-manager';
import CronService from '~/server/service/cron';
import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

import {
  AuditLogBulkExportJobInProgressJobStatus,
  AuditLogBulkExportJobStatus,
} from '../../interfaces/audit-log-bulk-export';
import { auditLogBulkExportJobCronService } from './audit-log-bulk-export-job-cron';

const logger = loggerFactory(
  'growi:service:audit-log-bulk-export-job-clean-up-cron',
);

/**
 * Manages cronjob which deletes unnecessary audit log bulk export jobs
 */
class AuditLogBulkExportJobCleanUpCronService extends CronService {
  crowi: Crowi;

  constructor(crowi: Crowi) {
    super();
    this.crowi = crowi;
  }

  override getCronSchedule(): string {
    return '0 */6 * * *';
  }

  override async executeJob(): Promise<void> {
    await this.deleteExpiredExportJobs();
    await this.deleteDownloadExpiredExportJobs();
    await this.deleteFailedExportJobs();
    await this.deleteAbandonedOutputDirs();
  }

  /**
   * Delete audit log bulk export jobs which are on-going and has passed the limit time for execution
   */
  async deleteExpiredExportJobs() {
    const exportJobExpirationSeconds = configManager.getConfig(
      'app:bulkExportJobExpirationSeconds',
    );

    const thresholdDate = new Date(
      Date.now() - exportJobExpirationSeconds * 1000,
    );

    const expiredExportJobs = await prisma.auditlogbulkexportjobs.findMany({
      where: {
        status: { in: Object.values(AuditLogBulkExportJobInProgressJobStatus) },
        createdAt: { lt: thresholdDate },
      },
    });

    await Promise.all(
      expiredExportJobs.map((job) =>
        auditLogBulkExportJobCronService?.expireJob(job),
      ),
    );
    await prisma.auditlogbulkexportjobs.deleteMany({
      where: {
        id: { in: expiredExportJobs.map(({ id }) => id) },
        // completed just before it could be failed
        status: { not: AuditLogBulkExportJobStatus.completed },
      },
    });
  }

  /**
   * Delete audit log bulk export jobs which have completed but the due time for downloading has passed
   */
  async deleteDownloadExpiredExportJobs() {
    const downloadExpirationSeconds = configManager.getConfig(
      'app:bulkExportDownloadExpirationSeconds',
    );
    const thresholdDate = new Date(
      Date.now() - downloadExpirationSeconds * 1000,
    );

    const downloadExpiredExportJobs =
      await prisma.auditlogbulkexportjobs.findMany({
        where: {
          status: AuditLogBulkExportJobStatus.completed,
          completedAt: { lt: thresholdDate },
        },
      });

    const cleanUp = async (job: auditlogbulkexportjobs) => {
      if (job.attachmentId == null) return;

      const hasSameAttachmentAndDownloadNotExpired =
        await prisma.auditlogbulkexportjobs.findFirst({
          where: {
            attachmentId: job.attachmentId,
            id: { not: job.id },
            completedAt: { gte: thresholdDate },
          },
        });
      if (hasSameAttachmentAndDownloadNotExpired == null) {
        await this.crowi.attachmentService?.removeAttachment(job.attachmentId);
      }
    };

    await this.cleanUpAndDeleteBulkExportJobs(
      downloadExpiredExportJobs,
      cleanUp,
    );
  }

  /**
   * Delete audit log bulk export jobs which have failed
   */
  async deleteFailedExportJobs() {
    await prisma.auditlogbulkexportjobs.deleteMany({
      where: { status: AuditLogBulkExportJobStatus.failed },
    });
  }

  /**
   * Delete the files on this server that an interrupted run left behind. A run
   * cannot be older than the time limit, because its job is deleted by then.
   */
  async deleteAbandonedOutputDirs() {
    const exportJobExpirationSeconds = configManager.getConfig(
      'app:bulkExportJobExpirationSeconds',
    );
    await auditLogBulkExportJobCronService?.removeOutputDirsOlderThan(
      new Date(Date.now() - exportJobExpirationSeconds * 1000),
    );
  }

  async cleanUpAndDeleteBulkExportJobs(
    auditLogBulkExportJobs: auditlogbulkexportjobs[],
    cleanUp: (job: auditlogbulkexportjobs) => Promise<void>,
  ): Promise<void> {
    const results = await Promise.allSettled(
      auditLogBulkExportJobs.map((job) => cleanUp(job)),
    );
    results.forEach((result) => {
      if (result.status === 'rejected') logger.error(result.reason);
    });

    const cleanedUpJobs = auditLogBulkExportJobs.filter(
      (_, index) => results[index].status === 'fulfilled',
    );
    if (cleanedUpJobs.length > 0) {
      const cleanedUpJobIds = cleanedUpJobs.map((job) => job.id);
      await prisma.auditlogbulkexportjobs.deleteMany({
        where: { id: { in: cleanedUpJobIds } },
      });
    }
  }
}

export let auditLogBulkExportJobCleanUpCronService:
  | AuditLogBulkExportJobCleanUpCronService
  | undefined;
export default function instantiate(crowi: Crowi): void {
  auditLogBulkExportJobCleanUpCronService =
    new AuditLogBulkExportJobCleanUpCronService(crowi);
}
