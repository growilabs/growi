import { performance } from 'node:perf_hooks';
import mongoose, { Types } from 'mongoose';

import type { Prisma } from '~/generated/prisma/client';
import type { PageModel } from '~/server/models/page';
import PageModelFactory from '~/server/models/page';
import { prisma } from '~/utils/prisma';

import type { BacklinksBackfillProgressData } from '../../../interfaces/page-link-backfill';
import { ensurePageLinkIndexes } from '../../models/page-link-indexes';
import { throwOnWriteErrors } from '../../models/throw-on-write-errors';
import { PageLinkBackfillCron } from './cron';
import type { BackfillPacing } from './pacing';

// Shared by the `cron*.exclusive.integ.ts` suites. They must stay in the exclusive project: the
// walk scans the whole `pages` collection, so every test empties it.

export const SITE_URL = 'https://wiki.example';
const JOB_COLLECTION = 'pagelinkbackfilljobs';

export const DEFAULT_PACING: BackfillPacing = {
  dutyCyclePercent: 100,
  maxPagesPerSecond: 1000,
  maxBodyKiB: 256,
};

/** Past the checkpoint interval, so the next page ends with a checkpoint. */
export const FORCE_CHECKPOINT_MS = 11_000;

// Armed but due only at New Year's midnight, so a test can watch a poll stop itself while
// driving every tick by hand.
const NEVER_DURING_TEST = '0 0 1 1 *';
const armedCrons: PageLinkBackfillCron[] = [];

let Page: PageModel | undefined;

const pageModel = (): PageModel => {
  if (Page == null)
    throw new Error('registerCronFixtureHooks() was not called');
  return Page;
};

/** Empties every collection the walk reads or writes and recreates the job document idle. */
const resetBackfillState = async (): Promise<void> => {
  await pageModel().deleteMany({});
  await prisma.revisions.deleteMany({});
  await prisma.pagelinks.deleteMany({});
  await prisma.pageredirects.deleteMany({});
  await resetJobAndRows();
};

/** Back to no rows and an idle job with coverage `none`, keeping the seeded pages. */
export const resetJobAndRows = async (): Promise<void> => {
  await prisma.pagelinks.deleteMany({});
  await prisma.pagelinkbackfilljobs.deleteMany({});
  await prisma.pagelinkbackfilljobs.ensureExists();
};

/** Registers the suite hooks; call once at the top level of each suite file. */
export const registerCronFixtureHooks = (): void => {
  beforeAll(async () => {
    const db = mongoose.connection.db;
    if (db == null) throw new Error('no mongoose connection');
    await ensurePageLinkIndexes(db);
    Page = PageModelFactory(null);
  });

  beforeEach(resetBackfillState);

  afterEach(() => {
    for (const cron of armedCrons.splice(0)) cron.stopCron();
  });
};

interface SeedPage {
  readonly id?: Types.ObjectId;
  readonly path: string;
  readonly body?: string;
  readonly updatedAt?: Date;
  readonly status?: string;
  readonly isEmpty?: boolean;
}

export const seedPage = async ({
  id = new Types.ObjectId(),
  path,
  body,
  updatedAt = new Date('2026-01-15T00:00:00Z'),
  status = 'published',
  isEmpty = false,
}: SeedPage): Promise<Types.ObjectId> => {
  await pageModel().create({ _id: id, path, grant: 1, status, isEmpty });
  const set: Record<string, unknown> = { updatedAt };
  if (body != null) {
    const revision = await prisma.revisions.create({
      data: { pageId: id.toString(), body },
    });
    set.revision = new Types.ObjectId(revision.id);
  }
  // Straight to the collection, so the fixture's updatedAt is not overwritten.
  await mongoose.connection
    .collection('pages')
    .updateOne({ _id: id }, { $set: set });
  return id;
};

/** Ascending ids, so the walk's `_id` order is the order they were minted in. */
export const mintIds = (count: number): Types.ObjectId[] =>
  Array.from({ length: count }, () => new Types.ObjectId());

export const patchJob = async (set: Prisma.InputJsonObject): Promise<void> => {
  const result = await prisma.$runCommandRaw({
    update: JOB_COLLECTION,
    updates: [{ q: {}, u: { $set: set } }],
  });
  throwOnWriteErrors(result, 'test patch of the job document');
};

export type Scope =
  | { kind: 'all' }
  | { kind: 'since'; since: Date }
  | { kind: 'maxPages'; maxPages: number }
  | { kind: 'skipped'; ignoreSizeCap: boolean };

/**
 * What the start endpoint writes for a new run: the request, with the run fields reset. Written
 * directly, so a run over skipped pages can be requested at any coverage.
 */
export const requestRun = (scope: Scope): Promise<void> =>
  patchJob({
    status: 'requested',
    requestedScope: {
      kind: scope.kind,
      maxPages: scope.kind === 'maxPages' ? scope.maxPages : null,
      since:
        scope.kind === 'since' ? { $date: scope.since.toISOString() } : null,
      ignoreSizeCap: scope.kind === 'skipped' ? scope.ignoreSizeCap : null,
    },
    requestedAt: { $date: new Date().toISOString() },
    runCutoff: null,
    runTotal: null,
    skippedRunStartedAt: null,
    skippedRunOverCapUntil: null,
    progressMarker: null,
    processed: 0,
    skippedPages: 0,
    failedAttempts: 0,
    retryAt: null,
  });

export const readJob = () => prisma.pagelinkbackfilljobs.findFirst({});

/** The page's current revision id, as an entry records it. */
export const revisionOf = async (
  pageId: Types.ObjectId,
): Promise<string | null> => {
  const page = await pageModel()
    .findById(pageId)
    .select({ revision: 1 })
    .lean<{ revision?: Types.ObjectId | null }>();
  return page?.revision?.toString() ?? null;
};

export interface EntryFact {
  readonly pageId: string;
  readonly revisionId: string | null;
  readonly reason: string;
}

/** The skipped page entries without their timestamps, in page id order. */
export const readEntryFacts = async (): Promise<EntryFact[]> =>
  ((await readJob())?.skippedPageEntries ?? [])
    .map(({ pageId, revisionId, reason }) => ({ pageId, revisionId, reason }))
    .sort((a, b) => (a.pageId < b.pageId ? -1 : 1));

/** Store skipped page entries as a run would have recorded them. */
export const storeEntries = (
  entries: readonly (EntryFact & { readonly skippedAt: Date })[],
): Promise<void> =>
  patchJob({
    skippedPageEntries: entries.map((entry) => ({
      pageId: { $oid: entry.pageId },
      revisionId: entry.revisionId != null ? { $oid: entry.revisionId } : null,
      reason: entry.reason,
      skippedAt: { $date: entry.skippedAt.toISOString() },
    })),
  });

export const readRows = () =>
  prisma.pagelinks.findMany({
    select: { fromPageId: true, toPath: true, toPageId: true },
    orderBy: [{ fromPageId: 'asc' }, { toPath: 'asc' }],
  });

export const sourcesWithRows = async (): Promise<string[]> =>
  [...new Set((await readRows()).map((row) => row.fromPageId ?? ''))].sort();

/**
 * A cron whose clock is the real one plus a virtual offset that its sleeps advance instead of
 * waiting, so a test runs at full speed while every measured page cycle is still real. `onSleep`
 * runs inside each rest, i.e. between pages, where another actor would interleave.
 */
export const createCron = ({
  pacing = DEFAULT_PACING,
  onSleep,
  armed = false,
}: {
  pacing?: BackfillPacing;
  onSleep?: (ctx: { sleeps: number; advance: (ms: number) => void }) => unknown;
  /** Start the scheduler (on a schedule that never fires here), to observe the self-stop. */
  armed?: boolean;
} = {}) => {
  let offsetMs = 0;
  let sleeps = 0;
  const emitted: BacklinksBackfillProgressData[] = [];
  const now = () => performance.now() + offsetMs;
  const advance = (ms: number) => {
    offsetMs += ms;
  };
  const cron = new PageLinkBackfillCron({
    cronSchedule: NEVER_DURING_TEST,
    pacing,
    getSiteUrl: () => SITE_URL,
    emitProgress: (data) => emitted.push(data),
    now,
    sleep: async (ms) => {
      advance(ms);
      sleeps += 1;
      await onSleep?.({ sleeps, advance });
    },
  });
  if (armed) {
    cron.startCron();
    armedCrons.push(cron);
  }
  return { cron, emitted, now };
};

/** For a test that arms a cron itself (e.g. through `claimNow`), so it is stopped afterwards. */
export const trackArmedCron = (cron: PageLinkBackfillCron): void => {
  armedCrons.push(cron);
};
