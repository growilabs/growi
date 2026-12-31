import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IUser } from '@growi/core';
import type archiver from 'archiver';
import mongoose from 'mongoose';

import type { auditlogbulkexportjobs } from '~/generated/prisma/client';
import type { SupportedActionType } from '~/interfaces/activity';
import { SupportedAction, SupportedTargetModel } from '~/interfaces/activity';
import type Crowi from '~/server/crowi';
import { findActivityUser } from '~/server/service/activity/index';
import CronService from '~/server/service/cron';
import { preNotifyService } from '~/server/service/pre-notify';
import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

import {
  AuditLogBulkExportJobInProgressJobStatus,
  AuditLogBulkExportJobStatus,
} from '../../../interfaces/audit-log-bulk-export';
import { LEASE_DURATION_MS } from '../../models/audit-log-bulk-export-job';
import { holdJobLease, type JobLease } from './job-lease';
import { compressAndUpload } from './steps/compress-and-upload';
import { exportAuditLogsToFsAsync } from './steps/exportAuditLogsToFsAsync';

const logger = loggerFactory('growi:service:audit-log-export-job-cron');

export interface IAuditLogBulkExportJobCronService {
  crowi: Crowi;
  pageBatchSize: number;
  maxLogsPerFile: number;
  compressFormat: archiver.Format;
  compressLevel: number;
}

/**
 * Manages cronjob which proceeds AuditLogBulkExportJobs in progress.
 * One run takes a job from the first record to the uploaded file. The lease
 * stored in the job keeps other cron ticks and other servers from starting it
 * again meanwhile; when a run dies, its lease expires and a later tick starts over.
 */
class AuditLogBulkExportJobCronService
  extends CronService
  implements IAuditLogBulkExportJobCronService
{
  crowi: Crowi;

  activityEvent: NodeJS.EventEmitter;

  private parallelExecLimit: number;

  tmpOutputRootDir = '/tmp/audit-log-bulk-export';

  pageBatchSize = 100;

  maxLogsPerFile = 50;

  compressFormat: archiver.Format = 'zip';

  compressLevel = 6;

  // A lease survives three failed attempts to extend it
  leaseExtendIntervalMs = LEASE_DURATION_MS / 4;

  constructor(crowi: Crowi) {
    super();
    this.crowi = crowi;
    this.activityEvent = crowi.events.activity;
    this.parallelExecLimit = 1;
  }

  override getCronSchedule(): string {
    return '*/10 * * * * *';
  }

  override async executeJob(): Promise<void> {
    const auditLogBulkExportJobInProgress =
      await prisma.auditlogbulkexportjobs.findMany({
        where: {
          status: {
            in: Object.values(AuditLogBulkExportJobInProgressJobStatus),
          },
        },
        orderBy: { createdAt: 'asc' },
        take: this.parallelExecLimit,
      });
    await Promise.all(
      auditLogBulkExportJobInProgress.map((auditLogBulkExportJob) =>
        this.proceedBulkExportJob(auditLogBulkExportJob),
      ),
    );
  }

  /**
   * Run the job to the end, or do nothing when another run holds it.
   */
  async proceedBulkExportJob(job: auditlogbulkexportjobs): Promise<void> {
    const token = randomUUID();
    const isClaimed = await prisma.auditlogbulkexportjobs.claimLease(
      job.id,
      token,
      new Date(),
    );
    if (!isClaimed) return;

    const lease = holdJobLease(job.id, token, this.leaseExtendIntervalMs);
    const jobDir = path.join(this.tmpOutputRootDir, job.id);
    // Not shared with other runs of the job: one that lost its lease may still
    // be writing.
    const outputDir = path.join(jobDir, token);
    try {
      await this.removeLeftovers(jobDir);
      await this.exportAndUpload(job, lease, outputDir);
    } catch (err) {
      await this.handleRunError(err, job, lease);
    } finally {
      lease.stopExtending();
      await this.removeOutputDir(outputDir);
    }
  }

  private async exportAndUpload(
    job: auditlogbulkexportjobs,
    lease: JobLease,
    outputDir: string,
  ): Promise<void> {
    // Queued before `usernames` was introduced, when users that could not be
    // found were dropped from the filter: the result would be wrong, and the
    // job does not tell whether any were. New jobs always store the list, even
    // when it is empty. Despite its type, a missing one reads as null.
    if (job.filters.usernames == null) {
      throw new Error(`The filter of the job is out of date: ${job.id}`);
    }

    const User = mongoose.model<IUser>('User');
    const user = await User.findById(job.userId);
    if (!user) {
      throw new Error(`User not found for audit log export job: ${job.id}`);
    }

    const totalExportedCount = await exportAuditLogsToFsAsync.bind(this)(
      job,
      outputDir,
      lease.signal,
    );
    if (totalExportedCount === 0) {
      await this.finish(
        job,
        lease,
        SupportedAction.ACTION_AUDIT_LOG_BULK_EXPORT_NO_RESULTS,
        { status: AuditLogBulkExportJobStatus.failed },
      );
      return;
    }

    await lease.update({
      status: AuditLogBulkExportJobStatus.uploading,
      totalExportedCount,
    });
    const attachmentId = await compressAndUpload.bind(this)(
      user,
      job,
      outputDir,
      lease.signal,
    );
    try {
      await this.finish(
        job,
        lease,
        SupportedAction.ACTION_AUDIT_LOG_BULK_EXPORT_COMPLETED,
        {
          status: AuditLogBulkExportJobStatus.completed,
          completedAt: new Date(),
          totalExportedCount,
          attachmentId,
        },
      );
    } catch (err) {
      const isCompletionRuledOut = await this.handleRunError(err, job, lease);
      if (isCompletionRuledOut) {
        await this.removeUnusedAttachment(attachmentId);
      }
    }
  }

  /**
   * End the job and notify the requester. Rejects without notifying when the
   * lease is lost.
   */
  private async finish(
    job: auditlogbulkexportjobs,
    lease: JobLease,
    action: SupportedActionType,
    result: Partial<auditlogbulkexportjobs>,
  ): Promise<void> {
    lease.stopExtending();
    await lease.update({ ...result, lease: { unset: true } });
    await this.notifyExportResult({ ...job, ...result, lease: null }, action);
  }

  /**
   * Fail the job unless this run has lost it.
   *
   * @returns whether it is certain that this run did not complete the job. An
   *   error from the DB leaves that open: the completion may have been written
   *   and only the reply lost.
   */
  private async handleRunError(
    err: unknown,
    job: auditlogbulkexportjobs,
    lease: JobLease,
  ): Promise<boolean> {
    if (lease.signal.aborted) {
      logger.info({ err, jobId: job.id }, 'Stopped a run that lost its job');
      return true;
    }
    try {
      await this.finish(
        job,
        lease,
        SupportedAction.ACTION_AUDIT_LOG_BULK_EXPORT_FAILED,
        { status: AuditLogBulkExportJobStatus.failed },
      );
      logger.error({ err, jobId: job.id }, 'Failed to export audit logs');
      return true;
    } catch (finishErr) {
      if (lease.signal.aborted) {
        logger.info({ err, jobId: job.id }, 'Stopped a run that lost its job');
        return false;
      }
      // The lease expires and a later tick starts over.
      logger.error({ err, jobId: job.id }, 'Failed to export audit logs');
      logger.error(
        { err: finishErr, jobId: job.id },
        'Failed to record the failure of the job',
      );
      return false;
    }
  }

  /** No job refers to the attachment, so nothing else would ever delete it. */
  private async removeUnusedAttachment(attachmentId: string): Promise<void> {
    try {
      await this.crowi.attachmentService.removeAttachment(attachmentId);
    } catch (err) {
      logger.error({ err, attachmentId }, 'Failed to remove the attachment');
    }
  }

  /**
   * Fail a job that has passed the time limit. A run that is still processing
   * it stops when it next extends the lease.
   */
  async expireJob(job: auditlogbulkexportjobs): Promise<void> {
    if (await prisma.auditlogbulkexportjobs.failIfInProgress(job.id)) {
      await this.notifyExportResult(
        { ...job, status: AuditLogBulkExportJobStatus.failed, lease: null },
        SupportedAction.ACTION_AUDIT_LOG_BULK_EXPORT_JOB_EXPIRED,
      );
    }
  }

  /**
   * Remove what a run that died on this server left. This fails when the
   * previous run is alive and still writing, as after a restart of the job; that
   * run removes its own files when it stops.
   */
  private async removeLeftovers(jobDir: string): Promise<void> {
    try {
      await fs.promises.rm(jobDir, { recursive: true, force: true });
    } catch (err) {
      logger.warn({ err, jobDir }, 'Left the files of a previous run');
    }
  }

  private async removeOutputDir(outputDir: string): Promise<void> {
    try {
      await fs.promises.rm(outputDir, { recursive: true, force: true });
      await fs.promises.rmdir(path.dirname(outputDir));
    } catch (err) {
      // The parent is missing when nothing was exported, and not empty when
      // another run of the job has started on this server.
      if (err.code !== 'ENOENT' && err.code !== 'ENOTEMPTY') {
        logger.error(err);
      }
    }
  }

  async removeOutputDirsOlderThan(threshold: Date): Promise<void> {
    const root = this.tmpOutputRootDir;
    if (!fs.existsSync(root)) return;
    const names = await fs.promises.readdir(root);
    await Promise.all(
      names.map(async (name) => {
        const dir = path.join(root, name);
        try {
          const { mtime } = await fs.promises.stat(dir);
          if (mtime < threshold) {
            await fs.promises.rm(dir, { recursive: true, force: true });
          }
        } catch (err) {
          logger.error(err);
        }
      }),
    );
  }

  private async notifyExportResult(
    auditLogBulkExportJob: auditlogbulkexportjobs,
    action: SupportedActionType,
  ) {
    try {
      logger.debug(
        { targetModel: SupportedTargetModel.MODEL_AUDIT_LOG_BULK_EXPORT_JOB },
        'Creating activity with targetModel',
      );
      const activity = await this.crowi.activityService.createActivity({
        action,
        targetModel: SupportedTargetModel.MODEL_AUDIT_LOG_BULK_EXPORT_JOB,
        target: auditLogBulkExportJob,
        user: await findActivityUser(auditLogBulkExportJob.userId),
      });
      if (activity == null) {
        return;
      }
      // createActivity's result never has `user` populated (only `userId`) --
      // reference the acting user we already have on hand instead.
      const getAdditionalTargetUsers = async () => [
        auditLogBulkExportJob.userId,
      ];
      const preNotify = preNotifyService.generatePreNotify(
        activity,
        getAdditionalTargetUsers,
      );
      this.activityEvent.emit(
        'updated',
        activity,
        auditLogBulkExportJob,
        preNotify,
      );
    } catch (err) {
      // The job has ended; a failed notice must not change its result.
      logger.error(err);
    }
  }
}

// eslint-disable-next-line import/no-mutable-exports
export let auditLogBulkExportJobCronService:
  | AuditLogBulkExportJobCronService
  | undefined;
export default function instantiate(crowi: Crowi): void {
  auditLogBulkExportJobCronService = new AuditLogBulkExportJobCronService(
    crowi,
  );
}
