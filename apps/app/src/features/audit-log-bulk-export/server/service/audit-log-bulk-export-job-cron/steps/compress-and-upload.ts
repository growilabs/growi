import type { IUser } from '@growi/core';
import type { Archiver } from 'archiver';
import archiver from 'archiver';
import type { HydratedDocument } from 'mongoose';

import type { auditlogbulkexportjobs } from '~/generated/prisma/client';
import { AttachmentType } from '~/server/interfaces/attachment';
import type { FileUploader } from '~/server/service/file-uploader';
import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

import type { IAuditLogBulkExportJobCronService } from '..';

const logger = loggerFactory(
  'growi:service:audit-log-export-job-cron:compress-and-upload-async',
);

function setUpAuditLogArchiver(
  this: IAuditLogBulkExportJobCronService,
): Archiver {
  const auditLogArchiver = archiver(this.compressFormat, {
    zlib: { level: this.compressLevel },
  });

  // good practice to catch warnings (ie stat failures and other non-blocking errors)
  auditLogArchiver.on('warning', (err) => {
    if (err.code === 'ENOENT') {
      logger.error(err);
    } else {
      auditLogArchiver.emit('error', err);
    }
  });

  return auditLogArchiver;
}

/**
 * Execute a pipeline that reads the audit log files from the temporal fs directory,
 * compresses them into a zip file, and uploads to the cloud storage.
 *
 * @returns the id of the created attachment
 */
export async function compressAndUpload(
  this: IAuditLogBulkExportJobCronService,
  user: HydratedDocument<IUser>,
  job: auditlogbulkexportjobs,
  outputDir: string,
  signal: AbortSignal,
): Promise<string> {
  const auditLogArchiver = setUpAuditLogArchiver.bind(this)();

  const originalName = `audit-logs-${job.filterHash}.zip`;
  const draft = prisma.attachments.createWithoutSave(
    null,
    user,
    originalName,
    this.compressFormat,
    0,
    AttachmentType.AUDIT_LOG_BULK_EXPORT,
  );
  const fileUploadService: FileUploader = this.crowi.fileUploadService;

  // An uploader that only pipes the stream (GridFS) neither handles its errors
  // nor settles after one.
  const archiveFailure = new Promise<never>((_resolve, reject) => {
    auditLogArchiver.on('error', reject);
  });
  const stop = () => auditLogArchiver.destroy(signal.reason);
  signal.addEventListener('abort', stop, { once: true });
  try {
    auditLogArchiver.directory(outputDir, false);
    auditLogArchiver.finalize();
    await Promise.race([
      fileUploadService.uploadAttachment(auditLogArchiver, draft),
      archiveFailure,
    ]);
  } finally {
    signal.removeEventListener('abort', stop);
  }

  const attachment = await prisma.attachments.create({
    data: { ...draft, fileSize: auditLogArchiver.pointer() },
  });
  return attachment.id;
}
