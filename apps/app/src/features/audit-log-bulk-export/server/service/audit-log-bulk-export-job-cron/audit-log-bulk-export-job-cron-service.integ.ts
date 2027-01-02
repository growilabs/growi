import fs from 'node:fs';
import path from 'node:path';
import { type Duplex, PassThrough, type Readable } from 'node:stream';
import type { IUser } from '@growi/core';
import mongoose from 'mongoose';
import unzipStream, { type Entry } from 'unzip-stream';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';

import type { Prisma } from '~/generated/prisma/client';
import { SupportedAction } from '~/interfaces/activity';
import type Crowi from '~/server/crowi';
import { ResponseMode } from '~/server/interfaces/attachment';
import Activity from '~/server/models/activity';
import { AttachmentService } from '~/server/service/attachment';
import { configManager } from '~/server/service/config-manager';
import type { FileUploader } from '~/server/service/file-uploader/file-uploader';
import { MultipartUploader } from '~/server/service/file-uploader/multipart-uploader';
import { prisma } from '~/utils/prisma';

import {
  AuditLogBulkExportFormat,
  AuditLogBulkExportJobStatus,
} from '../../../interfaces/audit-log-bulk-export';
import { auditLogBulkExportService } from '../audit-log-bulk-export';
import instanciateAuditLogBulkExportJobCronService, {
  auditLogBulkExportJobCronService,
} from './index';

type ExportedActivityData = {
  _id: string;
  action: string;
  user?: string;
  createdAt: string;
};

const readZip = async (
  readable: NodeJS.ReadableStream,
): Promise<ExportedActivityData[][]> => {
  const files: ExportedActivityData[][] = [];
  const parser = unzipStream.Parse() as unknown as Duplex;
  readable.on('error', (err) => parser.destroy(err));
  for await (const entry of readable.pipe(parser) as AsyncIterable<Entry>) {
    const chunks: Buffer[] = [];
    for await (const chunk of entry) chunks.push(chunk as Buffer);
    expect(entry.path).toMatch(/^audit-logs-[0-9a-f]{24}-\d+\.json$/);
    files.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  }
  return files;
};

// A point in the export that a test holds until it lets go.
const createGate = () => {
  let open = () => {};
  let reach = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const pass = () => {
    reach();
    return opened;
  };
  return { open, reached, pass };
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
  attachmentService?: AttachmentService;
};

const createMockCrowi = (): MockCrowi => {
  const crowi: MockCrowi = {
    fileUploadService: mockFileUploadService,
    events: { activity: mockEventEmitter },
    activityService: mockActivityService,
  };
  // Real, so that a removed attachment is gone from the DB as well.
  crowi.attachmentService = new AttachmentService(crowi as unknown as Crowi);
  return crowi;
};

describe('AuditLogBulkExportJobCronService Integration Test', () => {
  type CronService = NonNullable<typeof auditLogBulkExportJobCronService>;

  let cronService: CronService;
  let testUser: IUser & mongoose.Document;
  let testTmpDir: string;
  // The files in each uploaded ZIP, in the order the uploads finished
  let uploads: ExportedActivityData[][][];

  // Each call stands for one server: its own service and its own disk.
  const startServer = (name: string): CronService => {
    instanciateAuditLogBulkExportJobCronService(
      createMockCrowi() as unknown as Crowi,
    );
    if (!auditLogBulkExportJobCronService) {
      throw new Error('auditLogBulkExportJobCronService was not initialized');
    }
    const service = auditLogBulkExportJobCronService;
    service.tmpOutputRootDir = path.join(testTmpDir, name);
    service.maxLogsPerFile = 10;
    service.pageBatchSize = 5;
    return service;
  };

  const createJob = (
    data: Partial<Prisma.auditlogbulkexportjobsUncheckedCreateInput> = {},
  ) =>
    prisma.auditlogbulkexportjobs.create({
      data: {
        userId: testUser._id.toString(),
        filters: {},
        filterHash: 'test-hash',
        ...data,
      },
    });

  const findJob = (id: string) =>
    prisma.auditlogbulkexportjobs.findUniqueOrThrow({ where: { id } });

  const readStoredJob = (id: string) =>
    mongoose.connection
      .collection('auditlogbulkexportjobs')
      .findOne({ _id: new mongoose.Types.ObjectId(id) });

  // Ticks the cron until the job has ended.
  const runToEnd = async (jobId: string, service = cronService) => {
    await waitForCondition(async () => {
      await service.executeJob();
      return !['exporting', 'uploading'].includes(
        (await findJob(jobId)).status,
      );
    });
    return findJob(jobId);
  };

  const idsIn = (upload: ExportedActivityData[][]) =>
    upload.flat().map(({ _id }) => _id);

  const allActivityIds = async () =>
    (await Activity.find({}).sort({ _id: 1 })).map(({ _id }) => _id.toString());

  const notifiedActions = () =>
    (
      mockActivityService.createActivity.mock.calls as unknown as [
        { action: string },
      ][]
    ).map(([{ action }]) => action);

  const COMPLETED = SupportedAction.ACTION_AUDIT_LOG_BULK_EXPORT_COMPLETED;
  const FAILED = SupportedAction.ACTION_AUDIT_LOG_BULK_EXPORT_FAILED;
  const NO_RESULTS = SupportedAction.ACTION_AUDIT_LOG_BULK_EXPORT_NO_RESULTS;
  const EXPIRED = SupportedAction.ACTION_AUDIT_LOG_BULK_EXPORT_JOB_EXPIRED;

  // Holds the run that writes the `count`-th file from now.
  const holdAtFile = (count: number) => {
    const gate = createGate();
    const writeFile = fs.promises.writeFile;
    let written = 0;
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (...args) => {
      written += 1;
      if (written === count) await gate.pass();
      return writeFile(...args);
    });
    return gate;
  };

  const holdNextUpload = () => {
    const gate = createGate();
    vi.mocked(mockFileUploadService.uploadAttachment).mockImplementationOnce(
      async (readable) => {
        const files = await readZip(readable as unknown as Readable);
        await gate.pass();
        uploads.push(files);
      },
    );
    return gate;
  };

  // What is left once the process that held the job is gone and time has passed
  const expireLease = async (jobId: string) => {
    await mongoose.connection
      .collection('auditlogbulkexportjobs')
      .updateOne(
        { _id: new mongoose.Types.ObjectId(jobId) },
        { $set: { 'lease.expiresAt': new Date(0) } },
      );
  };

  const expectOneCompleteExport = async (jobId: string) => {
    expect(notifiedActions()).toEqual([COMPLETED]);
    const attachments = await prisma.attachments.findMany();
    expect(attachments).toHaveLength(1);
    expect(await findJob(jobId)).toMatchObject({
      status: AuditLogBulkExportJobStatus.completed,
      attachmentId: attachments[0].id,
      totalExportedCount: await Activity.countDocuments({}),
    });
  };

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
    testTmpDir = fs.mkdtempSync(path.join('/tmp', 'audit-log-export-test-'));
    cronService = startServer('server');

    uploads = [];
    mockFileUploadService.uploadAttachment = vi.fn(async (readable) => {
      uploads.push(await readZip(readable as unknown as Readable));
    });

    await Activity.insertMany(testActivities);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await Activity.deleteMany({});
    await prisma.auditlogbulkexportjobs.deleteMany();
    await prisma.attachments.deleteMany({});

    if (fs.existsSync(testTmpDir)) {
      fs.rmSync(testTmpDir, { recursive: true, force: true });
    }

    mockActivityService.createActivity.mockClear();
    mockEventEmitter.emit.mockClear();
  });

  afterAll(async () => {
    await User.deleteOne({ _id: testUser._id });
  });

  describe('1. Basic Operations (Happy Path)', () => {
    describe('1-1. No Filter → Export → ZIP → Upload', () => {
      it('should export all activities, create JSON files, and upload ZIP', async () => {
        const job = await createJob();

        await runToEnd(job.id);

        expect(uploads).toHaveLength(1);
        expect(idsIn(uploads[0]).sort()).toEqual(await allActivityIds());
        for (const file of uploads[0]) {
          expect(file.length).toBeLessThanOrEqual(cronService.maxLogsPerFile);
        }
        const [, attachment] = vi.mocked(mockFileUploadService.uploadAttachment)
          .mock.calls[0];
        expect(attachment.originalName).toBe('audit-logs-test-hash.zip');
        expect(attachment.fileName).toMatch(/\.zip$/);
        await expectOneCompleteExport(job.id);
      });

      it('should notify the job owner of the completion', async () => {
        const job = await createJob();

        await runToEnd(job.id);

        expect(mockActivityService.createActivity).toHaveBeenCalledWith(
          expect.objectContaining({
            action: COMPLETED,
            user: expect.objectContaining({ username: testUser.username }),
            target: expect.objectContaining({ id: job.id }),
          }),
        );
        expect(mockEventEmitter.emit).toHaveBeenCalledWith(
          'updated',
          expect.anything(),
          expect.objectContaining({
            id: job.id,
            status: AuditLogBulkExportJobStatus.completed,
          }),
          expect.anything(),
        );
      });
    });

    describe('1-2. With Filters (actions / dateFrom / dateTo / usernames)', () => {
      it('should export only filtered activities', async () => {
        const job = await createJob({
          filters: {
            actions: [
              SupportedAction.ACTION_PAGE_CREATE,
              SupportedAction.ACTION_PAGE_UPDATE,
            ],
            dateFrom: new Date('2023-01-01T00:00:00Z'),
            dateTo: new Date('2023-01-02T23:59:59Z'),
            usernames: ['testuser'],
          },
        });

        await runToEnd(job.id);

        expect(uploads[0].flat()).toEqual([
          expect.objectContaining({
            action: SupportedAction.ACTION_PAGE_CREATE,
            user: testUser._id.toString(),
          }),
          expect.objectContaining({
            action: SupportedAction.ACTION_PAGE_UPDATE,
            user: testUser._id.toString(),
          }),
        ]);
      });
    });

    describe('1-3. Zero Results', () => {
      it('should handle cases with no matching activities', async () => {
        const job = await createJob({
          filters: { actions: [SupportedAction.ACTION_USER_LOGOUT] },
        });

        const ended = await runToEnd(job.id);

        expect(ended.status).toBe(AuditLogBulkExportJobStatus.failed);
        expect(ended.totalExportedCount).toBe(0);
        expect(uploads).toEqual([]);
        expect(notifiedActions()).toEqual([NO_RESULTS]);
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
        const uploadCount = uploads.length;
        await runToEnd(jobId);
        return idsIn(uploads.slice(uploadCount).flat()).sort();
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

        const exported = await requestExport({ usernames: ['no-such-user'] });

        expect(exported).toEqual([]);
        expect(notifiedActions()).toEqual([NO_RESULTS]);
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

          expect((await findJob(jobId)).status).toBe(
            AuditLogBulkExportJobStatus.failed,
          );
          expect(uploads).toEqual([]);
          expect(notifiedActions()).toEqual([FAILED]);
        });

        it('should go on to the jobs queued after it', async () => {
          const ids = await seedActivities();
          await insertJob([], AuditLogBulkExportJobStatus.exporting);

          const exported = await requestExport({
            usernames: ['deleted-user'],
            actions: [LOGOUT],
          });

          expect(exported).toEqual([ids.deletedLogout]);
        });
      });
    });
  });

  describe('2. One Run per Job', () => {
    it('should not start a job again while its export is still running', async () => {
      const job = await createJob();
      const gate = holdAtFile(3);

      const firstTick = cronService.executeJob();
      await gate.reached;
      await cronService.executeJob();
      await cronService.executeJob();
      gate.open();
      await firstTick;
      await runToEnd(job.id);

      expect(uploads.map((upload) => idsIn(upload).sort())).toEqual([
        await allActivityIds(),
      ]);
      await expectOneCompleteExport(job.id);
    });

    it('should not upload again while the upload is still running', async () => {
      const job = await createJob();
      const gate = holdNextUpload();

      const ticks: Promise<void>[] = [];
      let isUploading = false;
      gate.reached.then(() => {
        isUploading = true;
      });
      await waitForCondition(() => {
        ticks.push(cronService.executeJob());
        return isUploading;
      });
      await cronService.executeJob();
      gate.open();
      await Promise.all(ticks);
      await runToEnd(job.id);

      expect(uploads).toHaveLength(1);
      await expectOneCompleteExport(job.id);
    });

    it('should let only one of two servers process a job', async () => {
      const job = await createJob();
      const another = startServer('another');

      await Promise.all([runToEnd(job.id), runToEnd(job.id, another)]);

      expect(uploads.map((upload) => idsIn(upload).sort())).toEqual([
        await allActivityIds(),
      ]);
      await expectOneCompleteExport(job.id);
    });

    it('should give a job to exactly one of the runs that claim it at once', async () => {
      const jobs = await Promise.all(
        Array.from({ length: 10 }, () => createJob()),
      );

      const claims = await Promise.all(
        jobs.map(({ id }) =>
          Promise.all(
            ['a', 'b', 'c', 'd'].map((token) =>
              prisma.auditlogbulkexportjobs.claimLease(id, token, new Date()),
            ),
          ),
        ),
      );

      for (const results of claims) {
        expect(results.filter((isClaimed) => isClaimed)).toHaveLength(1);
      }
    });

    it('should extend the lease for as long as the run lasts', async () => {
      const job = await createJob();
      const gate = holdNextUpload();
      cronService.leaseExtendIntervalMs = 20;

      const tick = cronService.executeJob();
      await gate.reached;
      const { lease } = await findJob(job.id);
      await waitForCondition(async () => {
        const latest = (await findJob(job.id)).lease;
        return Number(latest?.expiresAt) > Number(lease?.expiresAt);
      });
      gate.open();
      await tick;

      await expectOneCompleteExport(job.id);
      expect((await findJob(job.id)).lease).toBeNull();
    });
  });

  describe('3. Taking over an Interrupted Job', () => {
    it.each([
      ['on the server that has the files of the interrupted run', 'server'],
      ['on a server without those files', 'another'],
    ])('should export every record from the start %s', async (_label, name) => {
      const job = await createJob();
      // Never opened: the process is gone.
      const gate = holdAtFile(4);
      cronService.executeJob();
      await gate.reached;
      await expireLease(job.id);

      const successor = startServer(name);
      await runToEnd(job.id, successor);

      expect(uploads.map((upload) => idsIn(upload).sort())).toEqual([
        await allActivityIds(),
      ]);
      await expectOneCompleteExport(job.id);
      expect(fs.existsSync(path.join(successor.tmpOutputRootDir, job.id))).toBe(
        false,
      );
    });

    it('should start over a job that was interrupted while uploading', async () => {
      const job = await createJob({
        status: AuditLogBulkExportJobStatus.uploading,
        totalExportedCount: 10,
      });

      await runToEnd(job.id);

      expect(idsIn(uploads[0]).sort()).toEqual(await allActivityIds());
      await expectOneCompleteExport(job.id);
    });

    it('should start over a job stored before leases were introduced', async () => {
      const _id = new mongoose.Types.ObjectId();
      const activityIds = await allActivityIds();
      await mongoose.connection.collection('auditlogbulkexportjobs').insertOne({
        _id,
        __v: 0,
        user: testUser._id,
        filters: { usernames: [], actions: [] },
        filterHash: 'stored-before-leases',
        format: AuditLogBulkExportFormat.json,
        status: AuditLogBulkExportJobStatus.exporting,
        restartFlag: false,
        lastExportedId: activityIds[29],
        totalExportedCount: 30,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await runToEnd(_id.toString());

      expect(idsIn(uploads[0]).sort()).toEqual(activityIds);
      await expectOneCompleteExport(_id.toString());
    });

    it('should delete old files that no run came back for', async () => {
      const root = cronService.tmpOutputRootDir;
      for (const name of ['old', 'recent']) {
        fs.mkdirSync(path.join(root, name, 'run'), { recursive: true });
      }
      fs.utimesSync(path.join(root, 'old'), new Date(0), new Date(0));

      await cronService.removeOutputDirsOlderThan(
        new Date(Date.now() - 60 * 60 * 1000),
      );

      expect(fs.readdirSync(root)).toEqual(['recent']);
    });
  });

  describe('4. Losing the Job', () => {
    it('should stop exporting without touching the job or notifying', async () => {
      const job = await createJob();
      const gate = holdAtFile(2);
      cronService.leaseExtendIntervalMs = 20;

      const tick = cronService.executeJob();
      await gate.reached;
      const heldBySuccessor = {
        token: 'successor',
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      };
      await prisma.auditlogbulkexportjobs.update({
        where: { id: job.id },
        data: { lease: { set: heldBySuccessor } },
      });
      const taken = await readStoredJob(job.id);
      gate.open();
      await tick;

      expect(await readStoredJob(job.id)).toEqual(taken);
      expect(uploads).toEqual([]);
      expect(notifiedActions()).toEqual([]);
      expect(fs.readdirSync(cronService.tmpOutputRootDir)).toEqual([]);
    });

    it.each([
      [
        'reports the error of the stream',
        (readable: Readable, reject: (err: Error) => void) => {
          readable.on('error', reject);
        },
      ],
      ['only pipes the stream', () => {}],
    ])('should cut off an upload in progress when the uploader %s', async (_label, watch) => {
      const job = await createJob();
      const uploadStarted = createGate();
      vi.mocked(mockFileUploadService.uploadAttachment).mockImplementationOnce(
        (readable) =>
          new Promise((_resolve, reject) => {
            watch(readable as unknown as Readable, reject);
            uploadStarted.pass();
          }),
      );
      cronService.leaseExtendIntervalMs = 20;

      const tick = cronService.executeJob();
      await uploadStarted.reached;
      await auditLogBulkExportService.resetExportJob(job);
      await tick;

      expect((await findJob(job.id)).status).toBe(
        AuditLogBulkExportJobStatus.uploading,
      );
      expect(await prisma.attachments.count()).toBe(0);
      expect(notifiedActions()).toEqual([]);
    });

    it('should leave one attachment and one notice when the job is taken during the upload', async () => {
      const job = await createJob();
      const gate = holdNextUpload();
      const tick = cronService.executeJob();
      await gate.reached;
      await expireLease(job.id);

      await runToEnd(job.id, startServer('another'));
      const ended = await readStoredJob(job.id);
      gate.open();
      await tick;

      expect(await readStoredJob(job.id)).toEqual(ended);
      await expectOneCompleteExport(job.id);
      expect(mockFileUploadService.deleteFile).toHaveBeenCalledTimes(1);
    });

    it('should not fail the job when the run that lost it fails', async () => {
      const job = await createJob();
      const gate = createGate();
      vi.mocked(mockFileUploadService.uploadAttachment).mockImplementationOnce(
        async (readable) => {
          await readZip(readable as unknown as Readable);
          await gate.pass();
          throw new Error('Upload failed');
        },
      );
      const tick = cronService.executeJob();
      await gate.reached;
      await expireLease(job.id);

      await runToEnd(job.id, startServer('another'));
      gate.open();
      await tick;

      await expectOneCompleteExport(job.id);
    });

    it('should start over when the job is restarted, wherever it is running', async () => {
      const request = (restartJob: boolean) =>
        auditLogBulkExportService.createOrResetExportJob(
          {},
          AuditLogBulkExportFormat.json,
          testUser._id,
          restartJob,
        );
      const jobId = await request(false);
      const gate = holdAtFile(4);
      const tick = cronService.executeJob();
      await gate.reached;

      expect(await request(true)).toBe(jobId);
      await runToEnd(jobId, startServer('another'));
      gate.open();
      await tick;

      expect(idsIn(uploads[0]).sort()).toEqual(await allActivityIds());
      await expectOneCompleteExport(jobId);
    });

    it('should start over on the server where the previous run is still writing', async () => {
      const job = await createJob();
      const gate = holdAtFile(4);
      const tick = cronService.executeJob();
      await gate.reached;

      await auditLogBulkExportService.resetExportJob(job);
      // A file written during the removal makes it fail with ENOTEMPTY; removing
      // only the folder itself, which has files, fails in the same way every time.
      vi.spyOn(fs.promises, 'rm').mockImplementationOnce((dir) =>
        fs.promises.rmdir(dir),
      );
      await runToEnd(job.id);
      gate.open();
      await tick;

      expect(uploads.map((upload) => idsIn(upload).sort())).toEqual([
        await allActivityIds(),
      ]);
      await expectOneCompleteExport(job.id);
      expect(fs.readdirSync(cronService.tmpOutputRootDir)).toEqual([]);
    });
  });

  describe('5. Error Handling', () => {
    describe('when the DB reports an error for the completion of the job', () => {
      const failCompletion = (isWritten: boolean) => {
        const jobs = prisma.auditlogbulkexportjobs;
        const { updateAsHolder } = jobs;
        // Not vi.spyOn: restoring it removes the method from a Prisma model.
        onTestFinished(() => {
          jobs.updateAsHolder = updateAsHolder;
        });
        jobs.updateAsHolder = async (id, token, now, data) => {
          const isCompletion =
            data?.status === AuditLogBulkExportJobStatus.completed;
          const isHeld =
            !isCompletion || isWritten
              ? await updateAsHolder.call(jobs, id, token, now, data)
              : false;
          if (isCompletion) throw new Error('Connection lost');
          return isHeld;
        };
      };

      it('should delete the attachment once the job has failed', async () => {
        failCompletion(false);
        const job = await createJob();

        await cronService.executeJob();

        expect((await findJob(job.id)).status).toBe(
          AuditLogBulkExportJobStatus.failed,
        );
        expect(notifiedActions()).toEqual([FAILED]);
        expect(await prisma.attachments.count()).toBe(0);
        expect(mockFileUploadService.deleteFile).toHaveBeenCalledTimes(1);
      });

      it('should keep the attachment when the completion was written after all', async () => {
        failCompletion(true);
        const job = await createJob();

        await cronService.executeJob();

        const attachments = await prisma.attachments.findMany();
        expect(attachments).toHaveLength(1);
        expect(await findJob(job.id)).toMatchObject({
          status: AuditLogBulkExportJobStatus.completed,
          attachmentId: attachments[0].id,
        });
        expect(mockFileUploadService.deleteFile).not.toHaveBeenCalled();
      });
    });

    it('should fail the job once when the upload fails', async () => {
      vi.mocked(mockFileUploadService.uploadAttachment).mockImplementationOnce(
        async (readable) => {
          (readable as unknown as Readable).on('error', () => {}).resume();
          throw new Error('Upload failed');
        },
      );
      const job = await createJob();

      const ended = await runToEnd(job.id);

      expect(ended.status).toBe(AuditLogBulkExportJobStatus.failed);
      expect(ended.lease).toBeNull();
      expect(notifiedActions()).toEqual([FAILED]);
      expect(await prisma.attachments.count()).toBe(0);
      expect(fs.readdirSync(cronService.tmpOutputRootDir)).toEqual([]);
    });

    it('should fail the job when the files cannot be written', async () => {
      fs.writeFileSync(path.join(testTmpDir, 'not-a-directory'), '');
      cronService.tmpOutputRootDir = path.join(testTmpDir, 'not-a-directory');
      const job = await createJob();

      const ended = await runToEnd(job.id);

      expect(ended.status).toBe(AuditLogBulkExportJobStatus.failed);
      expect(notifiedActions()).toEqual([FAILED]);
    });

    it('should keep the completed export when the notice fails', async () => {
      mockActivityService.createActivity.mockRejectedValueOnce(
        new Error('Failed to notify'),
      );
      const job = await createJob();

      const ended = await runToEnd(job.id);

      expect(ended.status).toBe(AuditLogBulkExportJobStatus.completed);
      expect(await prisma.attachments.count()).toBe(1);
    });

    it('should fail with no results for nonexistent usernames', async () => {
      const job = await createJob({
        filters: { usernames: ['no-such-user'] },
      });

      const ended = await runToEnd(job.id);

      expect(ended.status).toBe(AuditLogBulkExportJobStatus.failed);
      expect(notifiedActions()).toEqual([NO_RESULTS]);
    });

    it('should notify once and stop the run when the job has passed the time limit', async () => {
      const job = await createJob();
      const gate = holdNextUpload();
      const tick = cronService.executeJob();
      await gate.reached;

      const another = startServer('another');
      await Promise.all([cronService.expireJob(job), another.expireJob(job)]);
      gate.open();
      await tick;

      expect((await findJob(job.id)).status).toBe(
        AuditLogBulkExportJobStatus.failed,
      );
      expect(notifiedActions()).toEqual([EXPIRED]);
      expect(await prisma.attachments.count()).toBe(0);
    });
  });
});
