/**
 * Integration tests for exportPagesToFsAsync against a real MongoDB + Prisma.
 *
 * Observable contract: the set of files written to the output dir for a job's
 * snapshots, regardless of how the snapshots fall across read batches or where
 * a previous run stopped.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import mongoose from 'mongoose';
import { mock } from 'vitest-mock-extended';

import {
  PageBulkExportFormat,
  PageBulkExportJobStatus,
} from '~/features/page-bulk-export/interfaces/page-bulk-export';
import type { pagebulkexportjobs } from '~/generated/prisma/client';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

import type { LookupAll } from '../../external-image';
import type { IPageBulkExportJobCronService } from '..';
import { exportPagesToFsAsync } from './export-pages-to-fs-async';

/** Resolves to the loopback image server started below. */
const TEST_IMAGE_HOST = 'img.example.test';

// The production lookup and address policy can never reach a loopback server
// (loopback is always rejected), so the tests swap only those two; the allowed
// list check and the fetch itself stay real.
vi.mock('../../external-image', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../external-image')>();
  return {
    ...actual,
    lookupAll: ((hostname) =>
      hostname === TEST_IMAGE_HOST
        ? Promise.resolve([{ address: '127.0.0.1', family: 4 }])
        : Promise.reject(
            new Error(`unexpected lookup: ${hostname}`),
          )) satisfies LookupAll,
    createAddressPolicy: () => (address: string) => address === '127.0.0.1',
  };
});

const newObjectId = (): string => new mongoose.Types.ObjectId().toHexString();

describe('exportPagesToFsAsync (real database)', () => {
  let tmpDir: string;
  let job: pagebulkexportjobs;

  beforeAll(async () => {
    // getPageWritable reads the attachment download timeout from config.
    await configManager.loadConfigs();
    // getPageWritable resolves the exporting user via mongoose.model('User');
    // no fixture embeds an attachment image, so the user is never read.
    if (!mongoose.modelNames().includes('User')) {
      mongoose.model('User', new mongoose.Schema({}));
    }
  });

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bulk-export-integ-'));
    job = await prisma.pagebulkexportjobs.create({
      data: {
        userId: newObjectId(),
        pageId: newObjectId(),
        format: PageBulkExportFormat.md,
        status: PageBulkExportJobStatus.exporting,
      },
    });
  });

  afterEach(async () => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await prisma.pagebulkexportpagesnapshots.deleteMany();
    await prisma.pagebulkexportjobs.deleteMany();
    await prisma.revisions.deleteMany();
  });

  async function seedSnapshot(
    pagePath: string,
    body = `body of ${pagePath}`,
  ): Promise<void> {
    const revision = await prisma.revisions.create({
      data: { pageId: newObjectId(), body },
    });
    await prisma.pagebulkexportpagesnapshots.create({
      data: {
        pageBulkExportJobId: job.id,
        path: pagePath,
        revisionId: revision.id,
      },
    });
  }

  /** Run the export and resolve once every snapshot has been written. */
  async function runExport(
    target: pagebulkexportjobs,
    pageBatchSize: number,
  ): Promise<void> {
    const svc = mock<IPageBulkExportJobCronService>();
    svc.getTmpOutputDir.mockReturnValue(tmpDir);
    svc.pageBatchSize = pageBatchSize;

    const finished = new Promise<void>((resolve, reject) => {
      svc.setStreamsInExecution.mockImplementation((_jobId, _readable, w) => {
        if (w instanceof Writable) {
          w.once('finish', resolve).once('error', reject);
        }
      });
    });
    await exportPagesToFsAsync.call(svc, target);
    await finished;
  }

  const listExportedFiles = (): string[] =>
    fs
      .readdirSync(tmpDir, { recursive: true, encoding: 'utf8' })
      .filter((f) => fs.statSync(path.join(tmpDir, f)).isFile())
      .sort();

  it('exports every snapshot when same-path snapshots straddle a batch boundary', async () => {
    // pages.path is not unique, so two snapshots can share a path. With a batch
    // size of 2 the pair of /b snapshots is split across the first and second
    // batch. Both write to b.md in id order, so the file ends up holding the
    // second snapshot's body only if that snapshot was read.
    await seedSnapshot('/a');
    await seedSnapshot('/b', 'first b');
    await seedSnapshot('/b', 'second b');
    await seedSnapshot('/c');

    await runExport(job, 2);

    expect(listExportedFiles()).toEqual(['a.md', 'b.md', 'c.md']);
    expect(fs.readFileSync(path.join(tmpDir, 'b.md'), 'utf8')).toBe('second b');
  });

  it('exports every snapshot when they span multiple batches', async () => {
    const paths = ['/a', '/b', '/c', '/d', '/e'];
    for (const p of paths) {
      await seedSnapshot(p);
    }

    await runExport(job, 2);

    expect(listExportedFiles()).toEqual(paths.map((p) => `${p.slice(1)}.md`));
    for (const p of paths) {
      expect(
        fs.readFileSync(path.join(tmpDir, `${p.slice(1)}.md`), 'utf8'),
      ).toBe(`body of ${p}`);
    }
  });

  it('resumes after lastExportedPagePath, skipping already-exported pages', async () => {
    await seedSnapshot('/a');
    await seedSnapshot('/b');
    await seedSnapshot('/c');
    const resumed = await prisma.pagebulkexportjobs.update({
      where: { id: job.id },
      data: { lastExportedPagePath: '/a' },
    });

    await runExport(resumed, 2);

    expect(listExportedFiles()).toEqual(['b.md', 'c.md']);
  });
  describe('external images', () => {
    const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    let imageServer: http.Server;
    let imageRequests: string[];
    let imageUrl: string;

    beforeEach(async () => {
      imageRequests = [];
      imageServer = http.createServer((req, res) => {
        imageRequests.push(req.url ?? '');
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(PNG_BYTES);
      });
      await new Promise<void>((resolve) => {
        imageServer.listen(0, '127.0.0.1', resolve);
      });
      const address = imageServer.address();
      if (address == null || typeof address === 'string') {
        throw new Error('the image server is not listening on a TCP port');
      }
      imageUrl = `http://${TEST_IMAGE_HOST}:${address.port}/diagram.png`;
    });

    afterEach(async () => {
      await new Promise<void>((resolve) => {
        imageServer.close(() => resolve());
      });
      await configManager.removeConfigs(
        ['app:bulkExportExternalImageAllowedHosts'],
        { skipPubsub: true },
      );
    });

    const allowTestImageHost = (): Promise<void> =>
      configManager.updateConfig(
        'app:bulkExportExternalImageAllowedHosts',
        [TEST_IMAGE_HOST],
        { skipPubsub: true },
      );

    const asPdfJob = (): Promise<pagebulkexportjobs> =>
      prisma.pagebulkexportjobs.update({
        where: { id: job.id },
        data: { format: PageBulkExportFormat.pdf },
      });

    const readImgSrcs = (html: string): string[] =>
      [...html.matchAll(/<img\b[^>]*?\ssrc="([^"]*)"/g)].map((m) => m[1]);

    it('fetches nothing for a pdf job while the allowed list is empty', async () => {
      await seedSnapshot('/docs/a', `![diagram](${imageUrl})`);

      await runExport(await asPdfJob(), 10);

      expect(imageRequests).toEqual([]);
      const html = fs.readFileSync(path.join(tmpDir, 'docs/a.html'), 'utf8');
      expect(readImgSrcs(html)).toEqual([imageUrl]);
      expect(fs.existsSync(path.join(tmpDir, '_bulk-export-assets'))).toBe(
        false,
      );
    });

    it('fetches nothing for an md job even when the host is allowed', async () => {
      await allowTestImageHost();
      const body = `<img src="${imageUrl}">\n\n![diagram](${imageUrl})`;
      await seedSnapshot('/docs/a', body);

      await runExport(job, 10);

      expect(imageRequests).toEqual([]);
      expect(fs.readFileSync(path.join(tmpDir, 'docs/a.md'), 'utf8')).toBe(
        body,
      );
    });

    it('saves an allowed external image as a job asset and points src at it relatively', async () => {
      await allowTestImageHost();
      await seedSnapshot('/docs/a', `![diagram](${imageUrl})`);

      await runExport(await asPdfJob(), 10);

      const htmlFile = path.join(tmpDir, 'docs/a.html');
      const [src] = readImgSrcs(fs.readFileSync(htmlFile, 'utf8'));
      expect(src).toMatch(/^\.\.\/_bulk-export-assets\/ext-[0-9a-f]{32}\.png$/);
      expect(
        fs.readFileSync(path.resolve(path.dirname(htmlFile), src)),
      ).toEqual(PNG_BYTES);
      expect(imageRequests).toEqual(['/diagram.png']);
    });
  });
});
