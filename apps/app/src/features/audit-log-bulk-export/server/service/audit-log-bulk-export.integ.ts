import { createHash } from 'node:crypto';
import mongoose from 'mongoose';

import type { SupportedActionType } from '~/interfaces/activity';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

import {
  AuditLogBulkExportFormat,
  AuditLogBulkExportJobStatus,
} from '../../interfaces/audit-log-bulk-export';
import {
  auditLogBulkExportService,
  DuplicateAuditLogBulkExportJobError,
} from './audit-log-bulk-export';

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
const User = mongoose.model('User', userSchema);

describe('AuditLogBulkExportService', () => {
  // biome-ignore lint/suspicious/noImplicitAnyLet: ignore
  let user;

  beforeAll(async () => {
    await configManager.loadConfigs();
    user = await User.create({
      name: 'Example for AuditLogBulkExportService Test',
      username: 'audit bulk export test user',
      email: 'auditBulkExportTestUser@example.com',
    });
  });

  afterEach(async () => {
    await prisma.auditlogbulkexportjobs.deleteMany();
  });

  afterAll(async () => {
    await User.deleteOne({ _id: user._id });
  });

  describe('createOrResetExportJob', () => {
    describe('normal cases', () => {
      it('should create a new export job with valid parameters', async () => {
        const filters: {
          actions: SupportedActionType[];
          dateFrom: Date;
          dateTo: Date;
        } = {
          actions: ['PAGE_VIEW', 'PAGE_CREATE'],
          dateFrom: new Date('2023-01-01'),
          dateTo: new Date('2023-12-31'),
        };

        const jobId = await auditLogBulkExportService.createOrResetExportJob(
          filters,
          AuditLogBulkExportFormat.json,
          user._id,
        );

        expect(jobId).toMatch(/^[0-9a-fA-F]{24}$/);

        const createdJob = await prisma.auditlogbulkexportjobs.findUnique({
          where: { id: jobId },
        });
        expect(createdJob).toBeDefined();
        expect(createdJob?.userId).toBe(user._id.toString());
        expect(createdJob?.format).toBe(AuditLogBulkExportFormat.json);
        expect(createdJob?.status).toBe(AuditLogBulkExportJobStatus.exporting);
        expect(createdJob?.totalExportedCount).toBe(0);
        expect(createdJob?.filters).toMatchObject({
          actions: ['PAGE_VIEW', 'PAGE_CREATE'],
          dateFrom: new Date('2023-01-01T00:00:00.000Z'),
          dateTo: new Date('2023-12-31T00:00:00.000Z'),
        });
      });

      it('should create a job with minimal filters', async () => {
        const filters: { actions: SupportedActionType[] } = {
          actions: ['PAGE_VIEW'],
        };

        const jobId = await auditLogBulkExportService.createOrResetExportJob(
          filters,
          AuditLogBulkExportFormat.json,
          user._id,
        );

        const createdJob = await prisma.auditlogbulkexportjobs.findUnique({
          where: { id: jobId },
        });
        expect(createdJob).toBeDefined();
        expect(createdJob?.format).toBe(AuditLogBulkExportFormat.json);
        expect(createdJob?.filters).toMatchObject({
          actions: ['PAGE_VIEW'],
        });
      });

      it.each([
        ['null', null],
        ['omitted', undefined],
      ])('should create a job with no action filter when actions is %s', async (_label, actions) => {
        const jobId = await auditLogBulkExportService.createOrResetExportJob(
          { actions },
          AuditLogBulkExportFormat.json,
          user._id,
        );

        const createdJob = await prisma.auditlogbulkexportjobs.findUnique({
          where: { id: jobId },
        });
        expect(createdJob?.filters.actions).toEqual([]);
      });

      it('should create a job with user filters', async () => {
        const filters: { usernames: string[]; actions: SupportedActionType[] } =
          {
            usernames: [user.username],
            actions: ['PAGE_CREATE'],
          };

        const jobId = await auditLogBulkExportService.createOrResetExportJob(
          filters,
          AuditLogBulkExportFormat.json,
          user._id,
        );

        const createdJob = await prisma.auditlogbulkexportjobs.findUnique({
          where: { id: jobId },
        });
        expect(createdJob?.filters.actions).toEqual(['PAGE_CREATE']);
        expect(createdJob?.filters.usernames).toEqual([user.username]);
      });

      // The cron takes a job without the list for one stored by an earlier version.
      it.each([
        ['given', ['alice']],
        ['omitted', undefined],
      ])('should store the usernames as a list when they are %s', async (_label, usernames) => {
        const jobId = await auditLogBulkExportService.createOrResetExportJob(
          { usernames },
          AuditLogBulkExportFormat.json,
          user._id,
        );

        // Check the document exactly as it is stored in the database.
        const storedJob = await mongoose.connection
          .collection('auditlogbulkexportjobs')
          .findOne({ _id: new mongoose.Types.ObjectId(jobId) });
        expect(storedJob?.filters).toEqual({
          usernames: usernames ?? [],
          actions: [],
        });
      });

      it('should reset existing job when restartJob is true', async () => {
        const filters: { actions: SupportedActionType[] } = {
          actions: ['PAGE_VIEW'],
        };

        const firstJobId =
          await auditLogBulkExportService.createOrResetExportJob(
            filters,
            AuditLogBulkExportFormat.json,
            user._id,
          );

        await prisma.auditlogbulkexportjobs.claimLease(
          firstJobId,
          'running',
          new Date(),
        );

        const secondJobId =
          await auditLogBulkExportService.createOrResetExportJob(
            filters,
            AuditLogBulkExportFormat.json,
            user._id,
            true,
          );

        expect(secondJobId).toBe(firstJobId);

        const job = await prisma.auditlogbulkexportjobs.findUnique({
          where: { id: firstJobId },
        });
        expect(job?.lease).toBeNull();
      });

      // The cron fails a job without usernames, so restarting it would never export anything.
      it.each([
        ['no filter', {}],
        ['an action filter', { actions: ['PAGE_VIEW' as const] }],
      ])('should create a new job instead of restarting one stored without usernames, with %s', async (_label, filters) => {
        const { insertedId } = await mongoose.connection
          .collection('auditlogbulkexportjobs')
          .insertOne({
            user: user._id,
            filters: { users: [], actions: [], ...filters },
            // Earlier versions left empty conditions out of the hash.
            filterHash: createHash('sha256')
              .update(JSON.stringify(filters))
              .digest('hex'),
            format: AuditLogBulkExportFormat.json,
            status: AuditLogBulkExportJobStatus.exporting,
            restartFlag: false,
            totalExportedCount: 0,
            createdAt: new Date(),
            updatedAt: new Date(),
          });

        const jobId = await auditLogBulkExportService.createOrResetExportJob(
          filters,
          AuditLogBulkExportFormat.json,
          user._id,
          true,
        );

        expect(jobId).not.toBe(insertedId.toString());
        const createdJob = await prisma.auditlogbulkexportjobs.findUnique({
          where: { id: jobId },
        });
        expect(createdJob?.filters.usernames).toEqual([]);
      });
    });

    describe('error cases', () => {
      it('should throw DuplicateAuditLogBulkExportJobError when duplicate job exists', async () => {
        const filters: { actions: SupportedActionType[] } = {
          actions: ['PAGE_VIEW'],
        };

        await auditLogBulkExportService.createOrResetExportJob(
          filters,
          AuditLogBulkExportFormat.json,
          user._id,
        );

        await expect(
          auditLogBulkExportService.createOrResetExportJob(
            filters,
            AuditLogBulkExportFormat.json,
            user._id,
          ),
        ).rejects.toThrow(DuplicateAuditLogBulkExportJobError);
      });

      it('should allow creating job with same filters for different user', async () => {
        const anotherUser = await User.create({
          name: 'Another User',
          username: 'another user',
          email: 'another@example.com',
        });

        const filters: { actions: SupportedActionType[] } = {
          actions: ['PAGE_VIEW'],
        };

        const firstJobId =
          await auditLogBulkExportService.createOrResetExportJob(
            filters,
            AuditLogBulkExportFormat.json,
            user._id,
          );

        const secondJobId =
          await auditLogBulkExportService.createOrResetExportJob(
            filters,
            AuditLogBulkExportFormat.json,
            anotherUser._id,
          );

        expect(firstJobId).not.toBe(secondJobId);

        await User.deleteOne({ _id: anotherUser._id });
      });

      it('should allow creating job with different filters for same user', async () => {
        const firstFilters: { actions: SupportedActionType[] } = {
          actions: ['PAGE_VIEW'],
        };
        const secondFilters: { actions: SupportedActionType[] } = {
          actions: ['PAGE_CREATE'],
        };

        const firstJobId =
          await auditLogBulkExportService.createOrResetExportJob(
            firstFilters,
            AuditLogBulkExportFormat.json,
            user._id,
          );

        const secondJobId =
          await auditLogBulkExportService.createOrResetExportJob(
            secondFilters,
            AuditLogBulkExportFormat.json,
            user._id,
          );

        expect(firstJobId).not.toBe(secondJobId);
      });

      it('should not treat requests differing only in usernames as duplicates', async () => {
        const createJob = (usernames?: string[]) =>
          auditLogBulkExportService.createOrResetExportJob(
            { actions: ['PAGE_VIEW'], usernames },
            AuditLogBulkExportFormat.json,
            user._id,
          );

        const jobIds = [
          await createJob(),
          await createJob(['deleted user 1']),
          await createJob(['deleted user 2']),
          await createJob([user.username]),
        ];

        expect(new Set(jobIds).size).toBe(jobIds.length);
      });

      it('should not throw error if previous job is completed', async () => {
        const filters: { actions: SupportedActionType[] } = {
          actions: ['PAGE_VIEW'],
        };

        const firstJobId =
          await auditLogBulkExportService.createOrResetExportJob(
            filters,
            AuditLogBulkExportFormat.json,
            user._id,
          );

        await prisma.auditlogbulkexportjobs.update({
          where: { id: firstJobId },
          data: { status: AuditLogBulkExportJobStatus.completed },
        });

        const secondJobId =
          await auditLogBulkExportService.createOrResetExportJob(
            filters,
            AuditLogBulkExportFormat.json,
            user._id,
          );

        expect(secondJobId).not.toBe(firstJobId);
      });
    });
  });

  describe('resetExportJob', () => {
    it('should take the job away from its run and let another one claim it', async () => {
      const jobs = prisma.auditlogbulkexportjobs;
      const jobId = await auditLogBulkExportService.createOrResetExportJob(
        { actions: ['PAGE_VIEW'] },
        AuditLogBulkExportFormat.json,
        user._id,
      );
      expect(await jobs.claimLease(jobId, 'running', new Date())).toBe(true);
      expect(await jobs.claimLease(jobId, 'next', new Date())).toBe(false);

      await auditLogBulkExportService.resetExportJob(
        await jobs.findUniqueOrThrow({ where: { id: jobId } }),
      );

      expect(await jobs.updateAsHolder(jobId, 'running', new Date())).toBe(
        false,
      );
      expect(await jobs.claimLease(jobId, 'next', new Date())).toBe(true);
    });
  });

  describe('filter canonicalization', () => {
    it('should ignore repeated usernames when detecting duplicates', async () => {
      await auditLogBulkExportService.createOrResetExportJob(
        { usernames: ['alice', 'alice'] },
        AuditLogBulkExportFormat.json,
        user._id,
      );

      await expect(
        auditLogBulkExportService.createOrResetExportJob(
          { usernames: ['alice'] },
          AuditLogBulkExportFormat.json,
          user._id,
        ),
      ).rejects.toThrow(DuplicateAuditLogBulkExportJobError);
    });

    it('should generate same job for logically equivalent filters', async () => {
      const filters1: { actions: SupportedActionType[]; usernames: string[] } =
        {
          actions: ['PAGE_VIEW', 'PAGE_CREATE'],
          usernames: ['alice', 'bob'],
        };

      const filters2: { actions: SupportedActionType[]; usernames: string[] } =
        {
          actions: ['PAGE_CREATE', 'PAGE_VIEW'],
          usernames: ['bob', 'alice'],
        };

      await auditLogBulkExportService.createOrResetExportJob(
        filters1,
        AuditLogBulkExportFormat.json,
        user._id,
      );

      await expect(
        auditLogBulkExportService.createOrResetExportJob(
          filters2,
          AuditLogBulkExportFormat.json,
          user._id,
        ),
      ).rejects.toThrow(DuplicateAuditLogBulkExportJobError);
    });

    it('should normalize date formats consistently', async () => {
      const dateString = '2023-01-01T00:00:00.000Z';
      const dateObject = new Date(dateString);

      const filters1: { actions: SupportedActionType[]; dateFrom: Date } = {
        actions: ['PAGE_VIEW'],
        dateFrom: new Date(dateString),
      };

      const filters2: { actions: SupportedActionType[]; dateFrom: Date } = {
        actions: ['PAGE_VIEW'],
        dateFrom: dateObject,
      };

      await auditLogBulkExportService.createOrResetExportJob(
        filters1,
        AuditLogBulkExportFormat.json,
        user._id,
      );

      await expect(
        auditLogBulkExportService.createOrResetExportJob(
          filters2,
          AuditLogBulkExportFormat.json,
          user._id,
        ),
      ).rejects.toThrow(DuplicateAuditLogBulkExportJobError);
    });
  });
});
