import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import type { IUser } from '@growi/core';
import type archiver from 'archiver';
import mongoose from 'mongoose';

import type { auditlogbulkexportjobs } from '~/generated/prisma/client';
import type { SupportedActionType } from '~/interfaces/activity';
import { SupportedAction, SupportedTargetModel } from '~/interfaces/activity';
import type Crowi from '~/server/crowi';
import type { ObjectIdLike } from '~/server/interfaces/mongoose-utils';
import { findActivityUser } from '~/server/service/activity/index';
import CronService from '~/server/service/cron';
import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

import {
  AuditLogBulkExportJobInProgressJobStatus,
  AuditLogBulkExportJobStatus,
} from '../../../interfaces/audit-log-bulk-export';
import {
  AuditLogBulkExportJobExpiredError,
  AuditLogBulkExportJobRestartedError,
} from './errors';

const logger = loggerFactory('growi:service:audit-log-export-job-cron');

export interface IAuditLogBulkExportJobCronService {
  crowi: Crowi;
  activityEvent: NodeJS.EventEmitter;
  tmpOutputRootDir: string;
  pageBatchSize: number;
  maxLogsPerFile: number;
  compressFormat: archiver.Format;
  compressLevel: number;
  proceedBulkExportJob(
    auditLogBulkExportJob: auditlogbulkexportjobs,
  ): Promise<void>;
  getTmpOutputDir(auditLogBulkExportJob: auditlogbulkexportjobs): string;
  getStreamInExecution(jobId: ObjectIdLike): Readable | undefined;
  setStreamInExecution(jobId: ObjectIdLike, stream: Readable): void;
  removeStreamInExecution(jobId: ObjectIdLike): void;
  notifyExportResultAndCleanUp(
    action: SupportedActionType,
    auditLogBulkExportJob: auditlogbulkexportjobs,
  ): Promise<void>;
  handleError(
    err: Error | null,
    auditLogBulkExportJob: auditlogbulkexportjobs,
  ): Promise<void>;
  cleanUpExportJobResources(
    auditLogBulkExportJob: auditlogbulkexportjobs,
    restarted?: boolean,
  ): Promise<void>;
}

import { preNotifyService } from '~/server/service/pre-notify';

import { compressAndUpload } from './steps/compress-and-upload';
import { exportAuditLogsToFsAsync } from './steps/exportAuditLogsToFsAsync';

/**
 * Manages cronjob which proceeds AuditLogBulkExportJobs in progress.
 * If AuditLogBulkExportJob finishes the current step, the next step will be started on the next cron execution.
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

  private streamInExecutionMemo: { [key: string]: Readable } = {};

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

  async proceedBulkExportJob(auditLogBulkExportJob: auditlogbulkexportjobs) {
    try {
      // Queued before `usernames` was introduced, when users that could not be
      // found were dropped from the filter: the result would be wrong, and the
      // job does not tell whether any were. New jobs always store the list, even
      // when it is empty. Despite its type, a missing one reads as null.
      if (auditLogBulkExportJob.filters.usernames == null) {
        await this.notifyExportResultAndCleanUp(
          SupportedAction.ACTION_AUDIT_LOG_BULK_EXPORT_FAILED,
          auditLogBulkExportJob,
        );
        return;
      }
      if (auditLogBulkExportJob.restartFlag) {
        await this.cleanUpExportJobResources(auditLogBulkExportJob, true);
        await prisma.auditlogbulkexportjobs.update({
          where: { id: auditLogBulkExportJob.id },
          data: {
            restartFlag: false,
            status: AuditLogBulkExportJobStatus.exporting,
            lastExportedId: null,
            totalExportedCount: 0,
          },
        });
        return;
      }
      const User = mongoose.model<IUser>('User');
      const user = await User.findById(auditLogBulkExportJob.userId);

      if (!user) {
        throw new Error(
          `User not found for audit log export job: ${auditLogBulkExportJob.id}`,
        );
      }

      if (
        auditLogBulkExportJob.status === AuditLogBulkExportJobStatus.exporting
      ) {
        await exportAuditLogsToFsAsync.bind(this)(auditLogBulkExportJob);
      } else if (
        auditLogBulkExportJob.status === AuditLogBulkExportJobStatus.uploading
      ) {
        await compressAndUpload.bind(this)(user, auditLogBulkExportJob);
      }
    } catch (err) {
      logger.error(err);
    }
  }

  getTmpOutputDir(auditLogBulkExportJob: auditlogbulkexportjobs): string {
    const jobId = auditLogBulkExportJob.id;
    return path.join(this.tmpOutputRootDir, jobId);
  }

  /**
   * Get the stream in execution for a job.
   * A getter method that includes "undefined" in the return type
   */
  getStreamInExecution(jobId: ObjectIdLike): Readable | undefined {
    return this.streamInExecutionMemo[jobId.toString()];
  }

  /**
   * Set the stream in execution for a job
   */
  setStreamInExecution(jobId: ObjectIdLike, stream: Readable) {
    this.streamInExecutionMemo[jobId.toString()] = stream;
  }

  /**
   * Remove the stream in execution for a job
   */
  removeStreamInExecution(jobId: ObjectIdLike) {
    delete this.streamInExecutionMemo[jobId.toString()];
  }

  async notifyExportResultAndCleanUp(
    action: SupportedActionType,
    auditLogBulkExportJob: auditlogbulkexportjobs,
  ): Promise<void> {
    try {
      const updatedJob = await prisma.auditlogbulkexportjobs.update({
        where: { id: auditLogBulkExportJob.id },
        data: {
          status:
            action === SupportedAction.ACTION_AUDIT_LOG_BULK_EXPORT_COMPLETED
              ? AuditLogBulkExportJobStatus.completed
              : AuditLogBulkExportJobStatus.failed,
        },
      });
      await this.notifyExportResult(updatedJob, action);
    } catch (err) {
      logger.error(err);
    }
    await this.cleanUpExportJobResources(auditLogBulkExportJob);
  }

  private async notifyExportResult(
    auditLogBulkExportJob: auditlogbulkexportjobs,
    action: SupportedActionType,
  ) {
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
    const getAdditionalTargetUsers = async () => [auditLogBulkExportJob.userId];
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
  }

  async handleError(
    err: Error | null,
    auditLogBulkExportJob: auditlogbulkexportjobs,
  ) {
    if (err == null) return;

    if (err instanceof AuditLogBulkExportJobExpiredError) {
      logger.error(err);
      await this.notifyExportResultAndCleanUp(
        SupportedAction.ACTION_AUDIT_LOG_BULK_EXPORT_JOB_EXPIRED,
        auditLogBulkExportJob,
      );
    } else if (err instanceof AuditLogBulkExportJobRestartedError) {
      logger.info(err.message);
      await this.cleanUpExportJobResources(auditLogBulkExportJob);
    } else {
      logger.error(err);
      await this.notifyExportResultAndCleanUp(
        SupportedAction.ACTION_AUDIT_LOG_BULK_EXPORT_FAILED,
        auditLogBulkExportJob,
      );
    }
  }

  async cleanUpExportJobResources(
    auditLogBulkExportJob: auditlogbulkexportjobs,
    restarted = false,
  ) {
    const streamInExecution = this.getStreamInExecution(
      auditLogBulkExportJob.id,
    );
    if (streamInExecution != null) {
      if (restarted) {
        streamInExecution.destroy(new AuditLogBulkExportJobRestartedError());
      } else {
        streamInExecution.destroy(new AuditLogBulkExportJobExpiredError());
      }
      this.removeStreamInExecution(auditLogBulkExportJob.id);
    }

    const promises = [
      fs.promises.rm(this.getTmpOutputDir(auditLogBulkExportJob), {
        recursive: true,
        force: true,
      }),
    ];

    const results = await Promise.allSettled(promises);
    results.forEach((result) => {
      if (result.status === 'rejected') logger.error(result.reason);
    });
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
