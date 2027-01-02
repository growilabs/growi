import { Schema } from 'mongoose';

import { Prisma } from '~/generated/prisma/client';
import { AllSupportedActions } from '~/interfaces/activity';
import { getOrCreateModel } from '~/server/util/mongoose-utils';
import type { prisma } from '~/utils/prisma';

import {
  AuditLogBulkExportFormat,
  AuditLogBulkExportJobInProgressJobStatus,
  AuditLogBulkExportJobStatus,
} from '../../interfaces/audit-log-bulk-export';

// TODO: remove mongoose model and use `prisma db push` after all models are migrated to prisma.
// Until then, use mongoose to automatically create collections and indexes when connected.
const auditLogBulkExportJobSchema = new Schema({
  user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  filters: {
    type: {
      usernames: [{ type: String }],
      actions: [{ type: String, enum: AllSupportedActions }],
      dateFrom: { type: Date },
      dateTo: { type: Date },
    },
    required: true,
  },
  filterHash: { type: String, required: true, index: true },
  format: {
    type: String,
    enum: Object.values(AuditLogBulkExportFormat),
    required: true,
    default: AuditLogBulkExportFormat.json,
  },
  status: {
    type: String,
    enum: Object.values(AuditLogBulkExportJobStatus),
    required: true,
    default: AuditLogBulkExportJobStatus.exporting,
  },
  lease: {
    type: new Schema(
      {
        token: { type: String, required: true },
        expiresAt: { type: Date, required: true },
      },
      { _id: false },
    ),
  },
  completedAt: { type: Date },
  totalExportedCount: { type: Number, default: 0 },
  attachment: { type: Schema.Types.ObjectId, ref: 'Attachment' },
});

getOrCreateModel('AuditLogBulkExportJob', auditLogBulkExportJobSchema);

export const LEASE_DURATION_MS = 60 * 1000;

const isInProgress: Prisma.auditlogbulkexportjobsWhereInput = {
  status: { in: Object.values(AuditLogBulkExportJobInProgressJobStatus) },
};

const newLease = (token: string, now: Date) => ({
  set: { token, expiresAt: new Date(now.getTime() + LEASE_DURATION_MS) },
});

export const extension = Prisma.defineExtension((client) => {
  return client.$extends({
    result: {
      auditlogbulkexportjobs: {
        // for backward compatibility with mongoose
        _id: {
          needs: { id: true },
          compute(model) {
            return model.id;
          },
        },
        // for backward compatibility with mongoose
        __v: {
          needs: { v: true },
          compute(model) {
            return model.v;
          },
        },
      },
    },
    model: {
      auditlogbulkexportjobs: {
        /**
         * Takes an in-progress job that nobody is processing, and rewinds it:
         * the files of an interrupted run may be on another server or gone, so
         * a run always starts from the first record.
         *
         * `expiresAt` is compared with the clock of the server that calls this.
         * A clock that is ahead can take a job from a live run, but that only
         * costs a rerun: the run that lost its token cannot write to the job any
         * more, and the server whose clock is ahead keeps the job from then on.
         */
        async claimLease(
          id: string,
          token: string,
          now: Date,
        ): Promise<boolean> {
          const context =
            Prisma.getExtensionContext<typeof prisma.auditlogbulkexportjobs>(
              this,
            );
          const { count } = await context.updateMany({
            where: {
              id,
              ...isInProgress,
              OR: [
                { lease: { isSet: false } },
                { lease: { equals: null } },
                { lease: { is: { expiresAt: { lt: now } } } },
              ],
            },
            data: {
              lease: newLease(token, now),
              status: AuditLogBulkExportJobStatus.exporting,
              totalExportedCount: 0,
            },
          });
          return count > 0;
        },

        /**
         * Writes to the job only while `token` holds it, and extends the lease
         * unless `data` says otherwise.
         */
        async updateAsHolder(
          id: string,
          token: string,
          now: Date,
          data: Prisma.auditlogbulkexportjobsUncheckedUpdateManyInput = {},
        ): Promise<boolean> {
          const context =
            Prisma.getExtensionContext<typeof prisma.auditlogbulkexportjobs>(
              this,
            );
          const { count } = await context.updateMany({
            where: { id, lease: { is: { token } } },
            data: { lease: newLease(token, now), ...data },
          });
          return count > 0;
        },

        /** Makes the current run, if any, stop; the next cron tick starts over. */
        async revokeLease(id: string): Promise<void> {
          const context =
            Prisma.getExtensionContext<typeof prisma.auditlogbulkexportjobs>(
              this,
            );
          await context.updateMany({
            where: { id },
            data: { lease: { unset: true } },
          });
        },

        /** Fails a job whoever holds it. False when it is no longer in progress. */
        async failIfInProgress(id: string): Promise<boolean> {
          const context =
            Prisma.getExtensionContext<typeof prisma.auditlogbulkexportjobs>(
              this,
            );
          const { count } = await context.updateMany({
            where: { id, ...isInProgress },
            data: {
              status: AuditLogBulkExportJobStatus.failed,
              lease: { unset: true },
            },
          });
          return count > 0;
        },
      },
    },
  });
});
