import { Types } from 'mongoose';

import type { Prisma } from '~/generated/prisma/client';
import { prisma } from '~/utils/prisma';

import {
  NO_SKIPPED_ENTRY_CHANGES,
  type SkippedEntriesMerge,
} from './page-link-backfill-job';
import { throwOnWriteErrors } from './throw-on-write-errors';

// `skippedPageEntries` and the run-over-skipped-pages fields of the job document: how the loop's
// fenced writes merge them, and that the admin requests leave the entries alone.

const COLLECTION = 'pagelinkbackfilljobs';
const OWNER = 'owner-a';
const LEASE = { leaseMs: 60_000 };

const jobs = () => prisma.pagelinkbackfilljobs;

const rawUpdate = async (u: Prisma.InputJsonObject): Promise<void> => {
  const result = await prisma.$runCommandRaw({
    update: COLLECTION,
    updates: [{ q: {}, u }],
  });
  throwOnWriteErrors(result, 'test patch of the job document');
};
const patchJobDocument = (set: Prisma.InputJsonObject) =>
  rawUpdate({ $set: set });

const readJob = () => jobs().findFirst({});

const PROGRESS = { progressMarker: null, processed: 1, skippedPages: 0 };

const id = () => new Types.ObjectId().toString();
const date = (iso: string) => ({ $date: iso });

interface StoredEntry {
  readonly pageId: string;
  readonly revisionId: string | null;
  readonly reason: 'over_cap' | 'failed';
  readonly skippedAt: string;
}

const storeEntries = (entries: readonly StoredEntry[]) =>
  patchJobDocument({
    skippedPageEntries: entries.map((entry) => ({
      pageId: { $oid: entry.pageId },
      revisionId: entry.revisionId != null ? { $oid: entry.revisionId } : null,
      reason: entry.reason,
      skippedAt: date(entry.skippedAt),
    })),
  });

/** The entries without their timestamps, which the database clock sets. */
const readEntryFacts = async () =>
  ((await readJob())?.skippedPageEntries ?? []).map(
    ({ pageId, revisionId, reason }) => ({ pageId, revisionId, reason }),
  );

const claim = async (): Promise<void> => {
  await patchJobDocument({ status: 'requested' });
  if (!(await jobs().tryClaim(OWNER, LEASE))) {
    throw new Error('fixture claim failed');
  }
};

describe('pagelinkbackfilljobs skipped page entries (integration)', () => {
  beforeEach(async () => {
    await jobs().deleteMany({});
    await jobs().ensureExists();
  });

  describe('the merge in the loop writes', () => {
    const [kept, indexed, reskipped] = [id(), id(), id()];
    const [revA, revB] = [id(), id()];
    const EXISTING: StoredEntry[] = [
      {
        pageId: kept,
        revisionId: revA,
        reason: 'over_cap',
        skippedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        pageId: indexed,
        revisionId: revA,
        reason: 'failed',
        skippedAt: '2026-01-02T00:00:00.000Z',
      },
      {
        pageId: reskipped,
        revisionId: revA,
        reason: 'failed',
        skippedAt: '2026-01-03T00:00:00.000Z',
      },
    ];
    const added = id();
    const MERGE: SkippedEntriesMerge = {
      removedPageIds: [indexed],
      recorded: [
        { pageId: reskipped, revisionId: revB, reason: 'over_cap' },
        { pageId: added, revisionId: null, reason: 'failed' },
      ],
    };
    const MERGED_FACTS = [
      { pageId: kept, revisionId: revA, reason: 'over_cap' },
      { pageId: reskipped, revisionId: revB, reason: 'over_cap' },
      { pageId: added, revisionId: null, reason: 'failed' },
    ];

    beforeEach(async () => {
      await claim();
      await storeEntries(EXISTING);
    });

    const mergingWrites = {
      checkpoint: (merge: SkippedEntriesMerge) =>
        jobs().checkpoint(OWNER, PROGRESS, merge, LEASE),
      finishComplete: (merge: SkippedEntriesMerge) =>
        jobs().finishComplete(OWNER, PROGRESS, merge, { kind: 'skipped' }),
    };

    describe.each(Object.entries(mergingWrites))('%s', (_name, write) => {
      it('removes the indexed page, replaces a re-skipped one, adds a new one, and keeps the rest', async () => {
        await write(MERGE);

        expect(await readEntryFacts()).toEqual(MERGED_FACTS);
      });

      it('stamps the recorded entries after every existing one, in walk order and with no ties', async () => {
        const before = Date.now();

        await write(MERGE);

        const entries = (await readJob())?.skippedPageEntries ?? [];
        const [keptAt, reskippedAt, addedAt] = entries.map((e) =>
          e.skippedAt.getTime(),
        );
        expect(keptAt).toBe(new Date(EXISTING[0].skippedAt).getTime());
        // The database clock; allow for it differing from this process's.
        expect(reskippedAt).toBeGreaterThan(before - 5000);
        expect(addedAt).toBeGreaterThan(reskippedAt);
      });

      it('merges into a document written before the array existed, as if it were empty', async () => {
        await rawUpdate({ $unset: { skippedPageEntries: '' } });

        await write(MERGE);

        expect(await readEntryFacts()).toEqual([
          { pageId: reskipped, revisionId: revB, reason: 'over_cap' },
          { pageId: added, revisionId: null, reason: 'failed' },
        ]);
      });

      it('leaves the entries as they are when nothing changed', async () => {
        await write(NO_SKIPPED_ENTRY_CHANGES);

        expect(await readEntryFacts()).toEqual(
          EXISTING.map(({ pageId, revisionId, reason }) => ({
            pageId,
            revisionId,
            reason,
          })),
        );
      });
    });

    it('stamps an entry recorded in a run over skipped pages after the run started, even when the clock has not moved on', async () => {
      const future = '2999-01-01T00:00:00.000Z';
      await patchJobDocument({ skippedRunStartedAt: date(future) });

      await jobs().checkpoint(OWNER, PROGRESS, MERGE, LEASE);

      const job = await readJob();
      const reskippedEntry = job?.skippedPageEntries.find(
        (e) => e.pageId === reskipped,
      );
      expect(reskippedEntry?.skippedAt.getTime()).toBeGreaterThan(
        new Date(future).getTime(),
      );
    });

    it('a failed ending leaves the entries as the last checkpoint saved them', async () => {
      await jobs().finishFailed(OWNER, 'boom', { retryDelaysMs: [60_000] });

      expect(await readEntryFacts()).toEqual(
        EXISTING.map(({ pageId, revisionId, reason }) => ({
          pageId,
          revisionId,
          reason,
        })),
      );
    });
  });

  describe('finishComplete of a run over skipped pages', () => {
    it('leaves the coverage and the completion time as they were', async () => {
      const coverage = {
        coverage: 'partial',
        coveredSince: date('2026-03-01T00:00:00.000Z'),
        completedAt: date('2026-03-02T00:00:00.000Z'),
      };
      await patchJobDocument(coverage);
      await claim();

      await jobs().finishComplete(OWNER, PROGRESS, NO_SKIPPED_ENTRY_CHANGES, {
        kind: 'skipped',
      });

      expect(await readJob()).toMatchObject({
        status: 'complete',
        claimedBy: null,
        coverage: 'partial',
        coveredSince: new Date('2026-03-01T00:00:00.000Z'),
        completedAt: new Date('2026-03-02T00:00:00.000Z'),
      });
    });
  });

  describe('startRun', () => {
    const [done, overCap, failed] = [id(), id(), id()];
    const rev = id();

    beforeEach(async () => {
      await claim();
      await storeEntries([
        {
          pageId: done,
          revisionId: rev,
          reason: 'failed',
          skippedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          pageId: overCap,
          revisionId: rev,
          reason: 'over_cap',
          skippedAt: '2026-01-02T00:00:00.000Z',
        },
        {
          pageId: failed,
          revisionId: rev,
          reason: 'failed',
          skippedAt: '2026-01-03T00:00:00.000Z',
        },
      ]);
      await patchJobDocument({
        runCutoff: date('2026-01-01T00:00:00.000Z'),
        progressMarker: { $oid: id() },
        processed: 9,
        skippedPages: 2,
      });
    });

    it('of a run over skipped pages drops the done entries and fixes the work set, after every entry', async () => {
      const before = Date.now();
      const overCapUntil = new Date('2026-01-02T00:00:00.000Z');

      const started = await jobs().startRun(
        OWNER,
        { kind: 'skipped', donePageIds: [done], overCapUntil, runTotal: 2 },
        LEASE,
      );

      expect(started).toBe(true);
      const job = await readJob();
      expect(job).toMatchObject({
        runCutoff: null,
        runTotal: 2,
        skippedRunOverCapUntil: overCapUntil,
        progressMarker: null,
        processed: 0,
        skippedPages: 0,
      });
      expect(job?.skippedPageEntries.map((e) => e.pageId)).toEqual([
        overCap,
        failed,
      ]);
      expect(job?.skippedRunStartedAt?.getTime()).toBeGreaterThan(
        before - 5000,
      );
    });

    it('of a run over skipped pages starts after an entry stamped ahead of the clock', async () => {
      const ahead = '2999-01-01T00:00:00.000Z';
      await storeEntries([
        { pageId: failed, revisionId: rev, reason: 'failed', skippedAt: ahead },
      ]);

      await jobs().startRun(
        OWNER,
        { kind: 'skipped', donePageIds: [], overCapUntil: null, runTotal: 1 },
        LEASE,
      );

      expect((await readJob())?.skippedRunStartedAt?.getTime()).toBeGreaterThan(
        new Date(ahead).getTime(),
      );
    });

    it('of a range run leaves the entries', async () => {
      await jobs().startRun(
        OWNER,
        { kind: 'range', runCutoff: null, runTotal: 5 },
        LEASE,
      );

      const job = await readJob();
      expect(job).toMatchObject({ runTotal: 5 });
      expect(job?.skippedPageEntries.map((e) => e.pageId)).toEqual([
        done,
        overCap,
        failed,
      ]);
    });
  });

  describe('admin requests', () => {
    const ENTRIES: StoredEntry[] = [
      {
        pageId: id(),
        revisionId: id(),
        reason: 'over_cap',
        skippedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        pageId: id(),
        revisionId: null,
        reason: 'failed',
        skippedAt: '2026-01-02T00:00:00.000Z',
      },
    ];
    const SKIPPED_RUN = {
      requestedScope: {
        kind: 'skipped',
        maxPages: null,
        since: null,
        ignoreSizeCap: true,
      },
      runTotal: 2,
      skippedRunStartedAt: date('2026-01-05T00:00:00.000Z'),
      skippedRunOverCapUntil: date('2026-01-01T00:00:00.000Z'),
    };

    beforeEach(async () => {
      await storeEntries(ENTRIES);
    });

    const expectEntriesUnchanged = async () =>
      expect((await readJob())?.skippedPageEntries).toEqual(
        ENTRIES.map((entry) => ({
          ...entry,
          skippedAt: new Date(entry.skippedAt),
        })),
      );

    it('Start keeps the entries and clears the previous run over skipped pages', async () => {
      await patchJobDocument({ ...SKIPPED_RUN, status: 'complete' });

      expect(await jobs().requestStart({ kind: 'all' })).not.toBeNull();

      expect(await readJob()).toMatchObject({
        skippedRunStartedAt: null,
        skippedRunOverCapUntil: null,
        runTotal: null,
      });
      await expectEntriesUnchanged();
    });

    it('Start stores a run over skipped pages with its opt-in', async () => {
      expect(
        await jobs().requestStart({ kind: 'skipped', ignoreSizeCap: true }),
      ).not.toBeNull();

      expect(await readJob()).toMatchObject({
        status: 'requested',
        requestedScope: {
          kind: 'skipped',
          maxPages: null,
          since: null,
          ignoreSizeCap: true,
        },
      });
      await expectEntriesUnchanged();
    });

    it.each([
      ['all', { coverage: 'all' }],
      [
        'partial',
        {
          coverage: 'partial',
          coveredSince: date('2026-03-01T00:00:00.000Z'),
        },
      ],
      ['none', { coverage: 'none' }],
    ])('Start accepts a run over skipped pages at coverage %s', async (_coverage, coverage) => {
      await patchJobDocument({ ...coverage, status: 'complete' });

      expect(
        await jobs().requestStart({ kind: 'skipped', ignoreSizeCap: false }),
      ).toMatchObject({ status: 'requested' });
    });

    it.each([
      [
        'no entry is recorded',
        () => patchJobDocument({ skippedPageEntries: [] }),
      ],
      [
        'the document predates the entries',
        () => rawUpdate({ $unset: { skippedPageEntries: '' } }),
      ],
      [
        'a run is active',
        () => patchJobDocument({ ...SKIPPED_RUN, status: 'requested' }),
      ],
    ])('Start refuses a run over skipped pages when %s, changing nothing', async (_case, arrange) => {
      await arrange();
      const before = await readJob();

      expect(
        await jobs().requestStart({ kind: 'skipped', ignoreSizeCap: true }),
      ).toBeNull();
      expect(await readJob()).toMatchObject({
        status: before?.status,
        requestedScope: before?.requestedScope ?? null,
        requestedAt: before?.requestedAt ?? null,
      });
    });

    it('Start still refuses a date scope at coverage all while entries are recorded', async () => {
      await patchJobDocument({ status: 'complete', coverage: 'all' });

      expect(await jobs().requestStart({ kind: 'all' })).toBeNull();
      expect(await readJob()).toMatchObject({ status: 'complete' });
    });

    it('Stop and Resume keep the entries and the work set of a run over skipped pages', async () => {
      await patchJobDocument({ ...SKIPPED_RUN, status: 'requested' });
      await jobs().tryClaim(OWNER, LEASE);
      await patchJobDocument({
        leaseExpiresAt: date('2000-01-01T00:00:00.000Z'),
      });

      expect(await jobs().requestStop()).toMatchObject({ status: 'stopped' });
      expect(await jobs().requestResume()).toMatchObject({
        status: 'requested',
      });

      expect(await readJob()).toMatchObject({
        requestedScope: { kind: 'skipped', ignoreSizeCap: true },
        runTotal: 2,
        skippedRunStartedAt: new Date('2026-01-05T00:00:00.000Z'),
        skippedRunOverCapUntil: new Date('2026-01-01T00:00:00.000Z'),
      });
      await expectEntriesUnchanged();
    });
  });
});
