import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { IUser } from '@growi/core';
import mongoose from 'mongoose';
import type { MockedFunction } from 'vitest';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { auditlogbulkexportjobs } from '~/generated/prisma/client';
import { SupportedAction } from '~/interfaces/activity';
import type Crowi from '~/server/crowi';
import { ResponseMode } from '~/server/interfaces/attachment';
import Activity, { type ActivityDocument } from '~/server/models/activity';
import type { AttachmentDraft } from '~/server/models/attachment';
import { configManager } from '~/server/service/config-manager';
import type { FileUploader } from '~/server/service/file-uploader/file-uploader';
import { MultipartUploader } from '~/server/service/file-uploader/multipart-uploader';
import { prisma } from '~/utils/prisma';

import {
  AuditLogBulkExportFormat,
  AuditLogBulkExportJobStatus,
} from '../../../interfaces/audit-log-bulk-export';
import { auditLogBulkExportService } from '../audit-log-bulk-export';
import {
  AuditLogBulkExportJobExpiredError,
  AuditLogBulkExportJobRestartedError,
} from './errors';
import instanciateAuditLogBulkExportJobCronService, {
  auditLogBulkExportJobCronService,
} from './index';

type ExportedActivityData = Pick<
  ActivityDocument,
  '_id' | 'action' | 'user'
> & {
  createdAt: Date;
};

const userSchema = new mongoose.Schema(
  {
    name: { type: String },
    username: { type: String, required: true, unique: true },
    email: { type: String, unique: true, sparse: true },
  },
  {
    timestamps: true,
  },
);
const User = mongoose.model<IUser>('User', userSchema);

async function waitForCondition(
  condition: () => boolean | Promise<boolean>,
  {
    timeoutMs = 2000,
    intervalMs = 50,
  }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<void> {
  const start = Date.now();

  while (true) {
    if (await condition()) return;

    if (Date.now() - start > timeoutMs) {
      throw new Error('waitForCondition: timeout exceeded');
    }

    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

async function waitForJobStatus(
  jobId: string,
  status: AuditLogBulkExportJobStatus,
): Promise<auditlogbulkexportjobs> {
  let latest: auditlogbulkexportjobs | null = null;

  await waitForCondition(async () => {
    latest = await prisma.auditlogbulkexportjobs.findUnique({
      where: { id: jobId },
    });
    return latest?.status === status;
  });

  if (!latest) {
    throw new Error('Job not found after waitForCondition succeeded');
  }
  return latest;
}

class MockMultipartUploader extends MultipartUploader {
  override get uploadId(): string {
    return 'mock-upload-id';
  }

  override async initUpload(): Promise<void> {}
  override async uploadPart(
    _part: Buffer,
    _partNumber: number,
  ): Promise<void> {}
  override async completeUpload(): Promise<void> {}
  override async abortUpload(): Promise<void> {}
  override async getUploadedFileSize(): Promise<number> {
    return 0;
  }
}

const mockFileUploadService: FileUploader = {
  uploadAttachment: vi.fn(),
  getIsUploadable: vi.fn(() => true),
  isWritable: vi.fn(() => Promise.resolve(true)),
  getIsReadable: vi.fn(() => true),
  isValidUploadSettings: vi.fn(() => true),
  getFileUploadEnabled: vi.fn(() => true),
  listFiles: vi.fn(() => []),
  saveFile: vi.fn(() => Promise.resolve()),
  deleteFile: vi.fn(),
  deleteFiles: vi.fn(),
  getFileUploadTotalLimit: vi.fn(() => 1024 * 1024 * 1024),
  getTotalFileSize: vi.fn(() => Promise.resolve(0)),
  checkLimit: vi.fn(() => Promise.resolve({ isUploadable: true })),
  determineResponseMode: vi.fn(() => ResponseMode.REDIRECT),
  respond: vi.fn(),
  findDeliveryFile: vi.fn(() => Promise.resolve(new PassThrough())),
  generateTemporaryUrl: vi.fn(() =>
    Promise.resolve({ url: 'mock-url', lifetimeSec: 3600 }),
  ),
  createMultipartUploader: vi.fn(
    (uploadKey: string, maxPartSize: number) =>
      new MockMultipartUploader(uploadKey, maxPartSize),
  ),
  abortPreviousMultipartUpload: vi.fn(() => Promise.resolve()),
};

const mockActivityService = {
  createActivity: vi.fn(() => Promise.resolve({ _id: 'mock-activity-id' })),
};

const mockEventEmitter = {
  emit: vi.fn(),
};

type MockCrowi = Pick<Crowi, 'fileUploadService'> & {
  events: { activity: typeof mockEventEmitter };
  activityService: typeof mockActivityService;
};

const createMockCrowi = (): MockCrowi => ({
  fileUploadService: mockFileUploadService,
  events: { activity: mockEventEmitter },
  activityService: mockActivityService,
});

describe('AuditLogBulkExportJobCronService Integration Test', () => {
  let cronService: NonNullable<typeof auditLogBulkExportJobCronService>;
  let crowi: MockCrowi;
  let testUser: IUser & mongoose.Document;
  let testTmpDir: string;
  let uploadAttachmentSpy: MockedFunction<
    (
      readable: NodeJS.ReadableStream,
      attachment: AttachmentDraft,
    ) => Promise<void>
  >;

  const testActivities = [
    {
      action: SupportedAction.ACTION_PAGE_CREATE,
      user: null,
      createdAt: new Date('2023-01-01T10:00:00Z'),
      snapshot: { username: 'testuser' },
    },
    {
      action: SupportedAction.ACTION_PAGE_UPDATE,
      user: null,
      createdAt: new Date('2023-01-02T10:00:00Z'),
      snapshot: { username: 'testuser' },
    },
    {
      action: SupportedAction.ACTION_PAGE_DELETE,
      user: null,
      createdAt: new Date('2023-01-03T10:00:00Z'),
      snapshot: { username: 'testuser' },
    },
    ...Array.from({ length: 50 }, (_, i) => {
      const baseDate = new Date('2023-01-04T10:00:00Z');
      const activityDate = new Date(baseDate.getTime() + i * 60000);
      return {
        action: SupportedAction.ACTION_PAGE_VIEW,
        user: null,
        createdAt: activityDate,
        snapshot: { username: 'testuser' },
      };
    }),
  ];

  beforeAll(async () => {
    await configManager.loadConfigs();

    testUser = await User.create({
      name: 'Test User for Audit Log Export',
      username: 'auditlogexportcrontest',
      email: 'auditlogexportcrontest@example.com',
    });

    testActivities.forEach((activity) => {
      activity.user = testUser._id;
    });
  });

  beforeEach(async () => {
    crowi = createMockCrowi();
    instanciateAuditLogBulkExportJobCronService(crowi as unknown as Crowi);
    if (!auditLogBulkExportJobCronService) {
      throw new Error('auditLogBulkExportJobCronService was not initialized');
    }
    cronService = auditLogBulkExportJobCronService;

    testTmpDir = fs.mkdtempSync(path.join('/tmp', 'audit-log-export-test-'));
    cronService.tmpOutputRootDir = testTmpDir;

    cronService.maxLogsPerFile = 10;
    cronService.pageBatchSize = 5;

    uploadAttachmentSpy = vi
      .fn()
      .mockImplementation(
        async (
          readable: NodeJS.ReadableStream,
          attachment: AttachmentDraft,
        ) => {
          const passThrough = new PassThrough();
          let totalSize = 0;

          passThrough.on('data', (chunk) => {
            totalSize += chunk.length;
          });

          await pipeline(readable, passThrough);

          attachment.fileSize = totalSize;
        },
      );
    mockFileUploadService.uploadAttachment = uploadAttachmentSpy;

    await Activity.insertMany(testActivities);
  });

  afterEach(async () => {
    await Activity.deleteMany({});
    await prisma.auditlogbulkexportjobs.deleteMany();
    await prisma.attachments.deleteMany({});

    if (fs.existsSync(testTmpDir)) {
      fs.rmSync(testTmpDir, { recursive: true, force: true });
    }

    vi.clearAllMocks();
  });

  afterAll(async () => {
    await User.deleteOne({ _id: testUser._id });
  });

  describe('1. Basic Operations (Happy Path)', () => {
    describe('1-1. No Filter → Export → ZIP → Upload', () => {
      it('should export all activities, create JSON files, and upload ZIP', async () => {
        const job = await prisma.auditlogbulkexportjobs.create({
          data: {
            userId: testUser._id.toString(),
            filters: {},
            format: AuditLogBulkExportFormat.json,
            status: AuditLogBulkExportJobStatus.exporting,
            filterHash: 'test-hash',
            restartFlag: false,
            totalExportedCount: 0,
          },
        });

        await cronService.proceedBulkExportJob(job);
        const afterExport = await waitForJobStatus(
          job.id,
          AuditLogBulkExportJobStatus.uploading,
        );

        const outputDir = cronService.getTmpOutputDir(afterExport);
        let hasFiles = false;
        let jsonFiles: string[] = [];

        if (fs.existsSync(outputDir)) {
          const files = fs.readdirSync(outputDir);
          jsonFiles = files.filter((file) => file.endsWith('.json'));
          hasFiles = jsonFiles.length > 0;
        }

        if (hasFiles) {
          expect(jsonFiles.length).toBeGreaterThan(0);

          const firstFile = path.join(outputDir, jsonFiles[0]);
          const content = JSON.parse(fs.readFileSync(firstFile, 'utf8'));
          expect(Array.isArray(content)).toBe(true);
          expect(content.length).toBeLessThanOrEqual(
            cronService.maxLogsPerFile,
          );
        }

        await cronService.proceedBulkExportJob(afterExport);
        await waitForCondition(() => uploadAttachmentSpy.mock.calls.length > 0);

        expect(uploadAttachmentSpy).toHaveBeenCalledTimes(1);
        const [readable, attachment] = uploadAttachmentSpy.mock.calls[0];
        expect(readable).toBeDefined();
        expect(attachment.originalName).toMatch(/audit-logs-.*\.zip$/);

        const updatedJob = await prisma.auditlogbulkexportjobs.findUnique({
          where: { id: job.id },
        });
        expect([
          AuditLogBulkExportJobStatus.uploading,
          AuditLogBulkExportJobStatus.completed,
        ]).toContain(updatedJob?.status);
        expect(updatedJob?.totalExportedCount).toBeGreaterThan(0);
      });
    });

    describe('1-2. With Filters (actions / dateFrom / dateTo / usernames)', () => {
      it('should export only filtered activities', async () => {
        const job = await prisma.auditlogbulkexportjobs.create({
          data: {
            userId: testUser._id.toString(),
            filters: {
              actions: [
                SupportedAction.ACTION_PAGE_CREATE,
                SupportedAction.ACTION_PAGE_UPDATE,
              ],
              dateFrom: new Date('2023-01-01T00:00:00Z'),
              dateTo: new Date('2023-01-02T23:59:59Z'),
              usernames: ['testuser'],
            },
            format: AuditLogBulkExportFormat.json,
            status: AuditLogBulkExportJobStatus.exporting,
            filterHash: 'filtered-hash',
            restartFlag: false,
            totalExportedCount: 0,
          },
        });

        await cronService.proceedBulkExportJob(job);
        const afterExport = await waitForJobStatus(
          job.id,
          AuditLogBulkExportJobStatus.uploading,
        );

        const outputDir = cronService.getTmpOutputDir(afterExport);
        const files = fs.readdirSync(outputDir);
        const jsonFiles = files.filter((file) => file.endsWith('.json'));

        if (jsonFiles.length > 0) {
          const content = JSON.parse(
            fs.readFileSync(path.join(outputDir, jsonFiles[0]), 'utf8'),
          );

          content.forEach((activity: ExportedActivityData) => {
            expect([
              SupportedAction.ACTION_PAGE_CREATE,
              SupportedAction.ACTION_PAGE_UPDATE,
            ]).toContain(activity.action);
            expect(new Date(activity.createdAt)).toBeInstanceOf(Date);
            expect(activity.user).toBe(testUser._id.toString());
          });
        }

        const updatedJob = await prisma.auditlogbulkexportjobs.findUnique({
          where: { id: job.id },
        });
        expect(updatedJob?.totalExportedCount).toBeLessThanOrEqual(2);
      });
    });

    describe('1-3. Zero Results', () => {
      it('should handle cases with no matching activities', async () => {
        const job = await prisma.auditlogbulkexportjobs.create({
          data: {
            userId: testUser._id.toString(),
            filters: {
              actions: [SupportedAction.ACTION_USER_LOGOUT],
            },
            format: AuditLogBulkExportFormat.json,
            status: AuditLogBulkExportJobStatus.exporting,
            filterHash: 'no-match-hash',
            restartFlag: false,
            totalExportedCount: 0,
          },
        });

        const notifySpy = vi.spyOn(cronService, 'notifyExportResultAndCleanUp');

        await cronService.proceedBulkExportJob(job);
        await waitForCondition(async () => {
          const updatedJob = await prisma.auditlogbulkexportjobs.findUnique({
            where: { id: job.id },
          });
          return updatedJob?.status !== AuditLogBulkExportJobStatus.exporting;
        });

        const afterExport = await prisma.auditlogbulkexportjobs.findUnique({
          where: { id: job.id },
        });
        if (!afterExport) {
          throw new Error('Job not found after export phase');
        }

        const outputDir = cronService.getTmpOutputDir(afterExport);
        const files = fs.existsSync(outputDir) ? fs.readdirSync(outputDir) : [];
        const jsonFiles = files.filter((file) => file.endsWith('.json'));

        expect(jsonFiles.length).toBeLessThanOrEqual(1);

        expect(afterExport.totalExportedCount).toBe(0);

        expect(notifySpy).toHaveBeenCalledWith(
          SupportedAction.ACTION_AUDIT_LOG_BULK_EXPORT_NO_RESULTS,
          expect.objectContaining({ id: job.id }),
        );
      });
    });

    describe('1-4. Username Filter', () => {
      const LOGIN = SupportedAction.ACTION_USER_LOGIN_WITH_LOCAL;
      const LOGOUT = SupportedAction.ACTION_USER_LOGOUT;

      // `testUser` is the only live User. "deleted-user" stands for a deleted
      // one: statusDelete() renames the User document, so no User has the
      // recorded name any more.
      const seedActivities = async () => {
        const deletedUserId = new mongoose.Types.ObjectId();
        const renamedFrom = 'name-before-rename';
        const [active, deleted, deletedLogout, beforeRename, noUsername] =
          await Activity.insertMany([
            {
              action: LOGIN,
              user: testUser._id,
              snapshot: { username: testUser.username },
            },
            {
              action: LOGIN,
              user: deletedUserId,
              snapshot: { username: 'deleted-user' },
            },
            {
              action: LOGOUT,
              user: deletedUserId,
              snapshot: { username: 'deleted-user' },
            },
            {
              action: LOGIN,
              user: testUser._id,
              snapshot: { username: renamedFrom },
            },
            { action: LOGIN, user: testUser._id, snapshot: {} },
            {
              action: LOGOUT,
              user: new mongoose.Types.ObjectId(),
              snapshot: { username: 'another-user' },
            },
          ]).then((docs) => docs.map((doc) => doc._id.toString()));
        return { active, deleted, deletedLogout, beforeRename, noUsername };
      };

      const runExport = async (jobId: string) => {
        const job = await prisma.auditlogbulkexportjobs.findUniqueOrThrow({
          where: { id: jobId },
        });
        await cronService.proceedBulkExportJob(job);
        await waitForCondition(async () => {
          const { status } =
            await prisma.auditlogbulkexportjobs.findUniqueOrThrow({
              where: { id: jobId },
            });
          return status !== AuditLogBulkExportJobStatus.exporting;
        });

        const outputDir = cronService.getTmpOutputDir(job);
        const files = fs.existsSync(outputDir) ? fs.readdirSync(outputDir) : [];
        return files
          .flatMap((file) =>
            JSON.parse(fs.readFileSync(path.join(outputDir, file), 'utf8')),
          )
          .map((activity) => String(activity._id))
          .sort();
      };

      const requestExport = async (
        filters: Parameters<
          typeof auditLogBulkExportService.createOrResetExportJob
        >[0],
      ) =>
        runExport(
          await auditLogBulkExportService.createOrResetExportJob(
            filters,
            AuditLogBulkExportFormat.json,
            testUser._id,
          ),
        );

      it('should export only the records of a deleted user', async () => {
        const ids = await seedActivities();

        const exported = await requestExport({ usernames: ['deleted-user'] });

        expect(exported).toEqual([ids.deleted, ids.deletedLogout].sort());
      });

      it('should combine the username filter with the action filter', async () => {
        const ids = await seedActivities();

        const exported = await requestExport({
          usernames: ['deleted-user'],
          actions: [LOGOUT],
        });

        expect(exported).toEqual([ids.deletedLogout]);
      });

      it('should export the records of both deleted and active users', async () => {
        const ids = await seedActivities();

        const exported = await requestExport({
          usernames: ['deleted-user', testUser.username],
        });

        expect(exported).toEqual(
          [ids.active, ids.deleted, ids.deletedLogout].sort(),
        );
      });

      it('should match the username recorded at the time of the activity', async () => {
        const ids = await seedActivities();

        expect(
          await requestExport({ usernames: ['name-before-rename'] }),
        ).toEqual([ids.beforeRename]);
        expect(await requestExport({ usernames: [testUser.username] })).toEqual(
          [ids.active],
        );
      });

      it('should export nothing when no record has the username', async () => {
        await seedActivities();
        const notifySpy = vi.spyOn(cronService, 'notifyExportResultAndCleanUp');

        const exported = await requestExport({ usernames: ['no-such-user'] });

        expect(exported).toEqual([]);
        expect(notifySpy).toHaveBeenCalledWith(
          SupportedAction.ACTION_AUDIT_LOG_BULK_EXPORT_NO_RESULTS,
          expect.anything(),
        );
      });

      it.each([
        ['omitted', undefined],
        ['empty', []],
      ])('should export every record when usernames is %s', async (_label, usernames) => {
        await seedActivities();

        const exported = await requestExport({ usernames });

        expect(exported).toHaveLength(await Activity.countDocuments({}));
      });

      describe('jobs stored without usernames by an earlier version', () => {
        // Raw insert: prisma.create() would fill in the default for the key
        // that such jobs do not have.
        const insertJob = async (
          users: mongoose.Types.ObjectId[],
          status: AuditLogBulkExportJobStatus,
        ) => {
          const jobId = new mongoose.Types.ObjectId();
          await mongoose.connection
            .collection('auditlogbulkexportjobs')
            .insertOne({
              _id: jobId,
              __v: 0,
              user: testUser._id,
              filters: { users, actions: [LOGIN] },
              filterHash: 'job-without-usernames-hash',
              format: AuditLogBulkExportFormat.json,
              status,
              restartFlag: false,
              totalExportedCount: 0,
              createdAt: new Date(),
              updatedAt: new Date(),
            });
          return jobId.toString();
        };

        it.each([
          ['exporting', 'with user IDs', () => [testUser._id]],
          ['exporting', 'without user IDs', () => []],
          ['uploading', 'with user IDs', () => [testUser._id]],
        ] as const)('should fail a job that is %s %s instead of exporting it', async (status, _label, getUsers) => {
          await seedActivities();
          const jobId = await insertJob([...getUsers()], status);

          await cronService.executeJob();

          const job = await prisma.auditlogbulkexportjobs.findUniqueOrThrow({
            where: { id: jobId },
          });
          expect(job.status).toBe(AuditLogBulkExportJobStatus.failed);
          expect(fs.existsSync(cronService.getTmpOutputDir(job))).toBe(false);
          expect(uploadAttachmentSpy).not.toHaveBeenCalled();
          expect(mockActivityService.createActivity).toHaveBeenCalledTimes(1);
          expect(mockActivityService.createActivity).toHaveBeenCalledWith(
            expect.objectContaining({
              action: SupportedAction.ACTION_AUDIT_LOG_BULK_EXPORT_FAILED,
              user: expect.objectContaining({ username: testUser.username }),
            }),
          );
        });

        it('should go on to the jobs queued after it', async () => {
          const ids = await seedActivities();
          await insertJob([], AuditLogBulkExportJobStatus.exporting);
          const nextJobId =
            await auditLogBulkExportService.createOrResetExportJob(
              { usernames: ['deleted-user'], actions: [LOGOUT] },
              AuditLogBulkExportFormat.json,
              testUser._id,
            );

          await cronService.executeJob();
          await cronService.executeJob();

          const nextJob = await waitForJobStatus(
            nextJobId,
            AuditLogBulkExportJobStatus.uploading,
          );
          const outputDir = cronService.getTmpOutputDir(nextJob);
          const exported = fs
            .readdirSync(outputDir)
            .flatMap((file) =>
              JSON.parse(fs.readFileSync(path.join(outputDir, file), 'utf8')),
            );
          expect(exported.map(({ _id }) => _id)).toEqual([ids.deletedLogout]);
        });
      });
    });
  });

  describe('2. Resumability', () => {
    describe('2-1. Resume from lastExportedId', () => {
      it('should resume export from the last exported ID without duplicates', async () => {
        const activities = await Activity.find({}).sort({ _id: 1 });
        const middleIndex = Math.floor(activities.length / 2);
        const lastExportedId = activities[middleIndex]._id.toString();

        const job = await prisma.auditlogbulkexportjobs.create({
          data: {
            userId: testUser._id.toString(),
            filters: {},
            format: AuditLogBulkExportFormat.json,
            status: AuditLogBulkExportJobStatus.exporting,
            filterHash: 'resume-hash',
            restartFlag: false,
            totalExportedCount: middleIndex,
            lastExportedId: lastExportedId,
          },
        });

        await cronService.proceedBulkExportJob(job);
        const afterExport = await waitForJobStatus(
          job.id,
          AuditLogBulkExportJobStatus.uploading,
        );

        const outputDir = cronService.getTmpOutputDir(afterExport);
        const files = fs.readdirSync(outputDir);
        const jsonFiles = files.filter((file) => file.endsWith('.json'));

        if (jsonFiles.length > 0) {
          const allExportedActivities: ExportedActivityData[] = [];

          for (const file of jsonFiles) {
            const content = JSON.parse(
              fs.readFileSync(path.join(outputDir, file), 'utf8'),
            );
            allExportedActivities.push(...content);
          }

          allExportedActivities.forEach((activity) => {
            expect(activity._id).not.toBe(lastExportedId);
            expect(
              new mongoose.Types.ObjectId(activity._id).getTimestamp(),
            ).toBeInstanceOf(Date);
          });
        }

        const updatedJob = await prisma.auditlogbulkexportjobs.findUnique({
          where: { id: job.id },
        });
        expect(updatedJob?.totalExportedCount).toBeGreaterThan(middleIndex);
      });
    });

    describe('2-2. totalExportedCount and lastExportedId Updates', () => {
      it('should properly update totalExportedCount and lastExportedId', async () => {
        const job = await prisma.auditlogbulkexportjobs.create({
          data: {
            userId: testUser._id.toString(),
            filters: {},
            format: AuditLogBulkExportFormat.json,
            status: AuditLogBulkExportJobStatus.exporting,
            filterHash: 'count-test-hash',
            restartFlag: false,
            totalExportedCount: 0,
          },
        });

        const initialCount = job.totalExportedCount ?? 0;

        await cronService.proceedBulkExportJob(job);
        const updatedJob = await waitForJobStatus(
          job.id,
          AuditLogBulkExportJobStatus.uploading,
        );
        expect(updatedJob?.totalExportedCount).toBeGreaterThan(initialCount);
        expect(updatedJob?.lastExportedId).not.toBeNull();

        const totalActivities = await Activity.countDocuments({});
        expect(updatedJob?.totalExportedCount).toBeLessThanOrEqual(
          totalActivities,
        );
      });
    });
  });

  describe('3. Upload and Compression', () => {
    describe('3-1. ZIP Content Validity', () => {
      it('should create valid ZIP with JSON files in root', async () => {
        const job = await prisma.auditlogbulkexportjobs.create({
          data: {
            userId: testUser._id.toString(),
            filters: {},
            format: AuditLogBulkExportFormat.json,
            status: AuditLogBulkExportJobStatus.exporting,
            filterHash: 'zip-test-hash',
            restartFlag: false,
            totalExportedCount: 0,
          },
        });

        await cronService.proceedBulkExportJob(job);
        const afterExport = await waitForJobStatus(
          job.id,
          AuditLogBulkExportJobStatus.uploading,
        );

        await cronService.proceedBulkExportJob(afterExport);
        await waitForCondition(() => uploadAttachmentSpy.mock.calls.length > 0);

        expect(uploadAttachmentSpy).toHaveBeenCalledTimes(1);
        const [readable, attachment] = uploadAttachmentSpy.mock.calls[0];
        expect(readable).toBeDefined();
        expect(attachment.fileName).toMatch(/\.zip$/);
      });
    });

    describe('3-2. Upload Failure Handling', () => {
      it('should handle upload failures gracefully', async () => {
        uploadAttachmentSpy.mockImplementationOnce(async (readable) => {
          readable.on('error', () => {});
          readable.resume();
          throw new Error('Upload failed');
        });

        const job = await prisma.auditlogbulkexportjobs.create({
          data: {
            userId: testUser._id.toString(),
            filters: {},
            format: AuditLogBulkExportFormat.json,
            status: AuditLogBulkExportJobStatus.uploading,
            filterHash: 'upload-fail-hash',
            restartFlag: false,
            totalExportedCount: 10,
          },
        });

        const notifySpy = vi.spyOn(cronService, 'notifyExportResultAndCleanUp');
        const cleanSpy = vi.spyOn(cronService, 'cleanUpExportJobResources');
        const handleSpy = vi.spyOn(cronService, 'handleError');

        await expect(
          cronService.proceedBulkExportJob(job),
        ).resolves.toBeUndefined();

        expect(uploadAttachmentSpy).toHaveBeenCalledTimes(1);
        expect(handleSpy).toHaveBeenCalledTimes(1);
        expect(notifySpy).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ id: job.id }),
        );
        expect(cleanSpy).toHaveBeenCalledWith(
          expect.objectContaining({ id: job.id }),
        );

        const reloaded = await prisma.auditlogbulkexportjobs.findUnique({
          where: { id: job.id },
        });
        expect(reloaded?.status).toBe(AuditLogBulkExportJobStatus.failed);

        const s = cronService.getStreamInExecution(job.id);
        expect(s).toBeUndefined();
      });
    });
  });

  describe('4. Error Handling', () => {
    describe('4-1. Nonexistent Users Filter', () => {
      it('should fail with no results for nonexistent usernames', async () => {
        const job = await prisma.auditlogbulkexportjobs.create({
          data: {
            userId: testUser._id.toString(),
            filters: {
              usernames: ['no-such-user'],
            },
            format: AuditLogBulkExportFormat.json,
            status: AuditLogBulkExportJobStatus.exporting,
            filterHash: 'bad-user-hash',
            restartFlag: false,
            totalExportedCount: 0,
          },
        });

        await cronService.proceedBulkExportJob(job);
        await waitForCondition(async () => {
          const updatedJob = await prisma.auditlogbulkexportjobs.findUnique({
            where: { id: job.id },
          });
          return updatedJob?.status === AuditLogBulkExportJobStatus.failed;
        });

        const updatedJob = await prisma.auditlogbulkexportjobs.findUnique({
          where: { id: job.id },
        });
        expect(updatedJob?.status).toBe(AuditLogBulkExportJobStatus.failed);
      });
    });

    describe('4-2. Stream/FS Errors', () => {
      it('should handle filesystem errors', async () => {
        cronService.tmpOutputRootDir = '/invalid/path/that/does/not/exist';

        const job = await prisma.auditlogbulkexportjobs.create({
          data: {
            userId: testUser._id.toString(),
            filters: {},
            format: AuditLogBulkExportFormat.json,
            status: AuditLogBulkExportJobStatus.exporting,
            filterHash: 'fs-error-hash',
            restartFlag: false,
            totalExportedCount: 0,
          },
        });

        await expect(async () => {
          await cronService.proceedBulkExportJob(job);
        }).not.toThrow();
      });
    });

    describe('4-3. Job Expiry and Restart Errors', () => {
      it('should handle AuditLogBulkExportJobExpiredError', async () => {
        const job = await prisma.auditlogbulkexportjobs.create({
          data: {
            userId: testUser._id.toString(),
            filters: {},
            format: AuditLogBulkExportFormat.json,
            status: AuditLogBulkExportJobStatus.exporting,
            filterHash: 'expired-error-hash',
            restartFlag: false,
            totalExportedCount: 0,
          },
        });

        const expiredError = new AuditLogBulkExportJobExpiredError();

        await cronService.handleError(expiredError, job);

        const updatedJob = await prisma.auditlogbulkexportjobs.findUnique({
          where: { id: job.id },
        });
        expect(updatedJob?.status).toBe(AuditLogBulkExportJobStatus.failed);
      });

      it('should handle AuditLogBulkExportJobRestartedError', async () => {
        const job = await prisma.auditlogbulkexportjobs.create({
          data: {
            userId: testUser._id.toString(),
            filters: {},
            format: AuditLogBulkExportFormat.json,
            status: AuditLogBulkExportJobStatus.exporting,
            filterHash: 'restarted-error-hash',
            restartFlag: false,
            totalExportedCount: 0,
          },
        });

        const restartedError = new AuditLogBulkExportJobRestartedError();

        await cronService.handleError(restartedError, job);
      });
    });
  });

  describe('5. State Transitions and Execution Control', () => {
    describe('5-1. State Flow', () => {
      it('should follow correct state transitions: exporting → uploading → completed', async () => {
        const job = await prisma.auditlogbulkexportjobs.create({
          data: {
            userId: testUser._id.toString(),
            filters: {},
            format: AuditLogBulkExportFormat.json,
            status: AuditLogBulkExportJobStatus.exporting,
            filterHash: 'state-flow-hash',
            restartFlag: false,
            totalExportedCount: 0,
          },
        });

        expect(job.status).toBe(AuditLogBulkExportJobStatus.exporting);

        await cronService.proceedBulkExportJob(job);
        const afterExport = await waitForJobStatus(
          job.id,
          AuditLogBulkExportJobStatus.uploading,
        );

        expect(afterExport?.status).toBe(AuditLogBulkExportJobStatus.uploading);

        await cronService.proceedBulkExportJob(afterExport);
        await waitForCondition(() => uploadAttachmentSpy.mock.calls.length > 0);

        await cronService.notifyExportResultAndCleanUp(
          SupportedAction.ACTION_AUDIT_LOG_BULK_EXPORT_COMPLETED,
          afterExport,
        );

        const finalJob = await prisma.auditlogbulkexportjobs.findUnique({
          where: { id: job.id },
        });
        expect(finalJob?.status).toBe(AuditLogBulkExportJobStatus.completed);

        // The completion notice must reach the job owner.
        expect(mockActivityService.createActivity).toHaveBeenCalledWith(
          expect.objectContaining({
            action: SupportedAction.ACTION_AUDIT_LOG_BULK_EXPORT_COMPLETED,
            user: expect.objectContaining({ username: testUser.username }),
            target: expect.objectContaining({ id: job.id }),
          }),
        );
        expect(mockEventEmitter.emit).toHaveBeenCalledWith(
          'updated',
          expect.anything(),
          expect.objectContaining({ id: job.id }),
          expect.anything(),
        );
      });
    });

    describe('5-2. Stream Lifecycle', () => {
      it('should properly manage stream execution lifecycle', async () => {
        const job = await prisma.auditlogbulkexportjobs.create({
          data: {
            userId: testUser._id.toString(),
            filters: {},
            format: AuditLogBulkExportFormat.json,
            status: AuditLogBulkExportJobStatus.exporting,
            filterHash: 'stream-lifecycle-hash',
            restartFlag: false,
            totalExportedCount: 0,
          },
        });

        await cronService.proceedBulkExportJob(job);
        const afterExport = await waitForJobStatus(
          job.id,
          AuditLogBulkExportJobStatus.uploading,
        );

        await cronService.cleanUpExportJobResources(afterExport);
        const streamAfterCleanup = cronService.getStreamInExecution(job.id);
        expect(streamAfterCleanup).toBeUndefined();
      });
    });

    describe('5-3. Restart Flag Handling', () => {
      it('should handle restartFlag correctly', async () => {
        const job = await prisma.auditlogbulkexportjobs.create({
          data: {
            userId: testUser._id.toString(),
            filters: {},
            format: AuditLogBulkExportFormat.json,
            status: AuditLogBulkExportJobStatus.exporting,
            filterHash: 'restart-flag-hash',
            restartFlag: true,
            totalExportedCount: 50,
            lastExportedId: 'some-previous-id',
          },
        });

        await cronService.proceedBulkExportJob(job);
        await waitForCondition(async () => {
          const updatedJob = await prisma.auditlogbulkexportjobs.findUnique({
            where: { id: job.id },
          });
          return updatedJob?.restartFlag === false;
        });

        const updatedJob = await prisma.auditlogbulkexportjobs.findUnique({
          where: { id: job.id },
        });

        expect(updatedJob?.restartFlag).toBe(false);
        expect(updatedJob?.totalExportedCount).toBe(0);
        expect(updatedJob?.lastExportedId).toBeNull();
        expect(updatedJob?.status).toBe(AuditLogBulkExportJobStatus.exporting);
      });
    });
  });
});
