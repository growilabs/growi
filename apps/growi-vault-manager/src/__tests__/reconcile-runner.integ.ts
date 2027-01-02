/**
 * The reconcile and rebuild steps against a real bare repository and a real
 * MongoDB. GROWI pages and revisions are seeded directly; each test reconciles
 * a subtree of its own, except the full reconcile and the rebuilds, which only
 * check the namespaces they created. No instruction is issued, so the worker's
 * server stays idle.
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 */

import { PageGrant } from '@growi/core';
import {
  VAULT_PLACEMENT_BATCH_SIZE,
  VAULT_PLACEMENT_FORMAT_VERSION,
  type VaultReconcileScope,
} from '@growi/core/dist/interfaces/vault';
import mongoose from 'mongoose';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { PageModel } from '../models/page.js';
import { VaultPagePlacementModel } from '../models/vault-page-placement.js';
import { VaultReconcileRunModel } from '../models/vault-reconcile-run.js';
import { VaultSyncStateModel } from '../models/vault-sync-state.js';
import { placePages } from '../services/placement/index.js';
import {
  runRebuildStep,
  runReconcileStep,
  type StepResult,
} from '../services/reconcile/index.js';
import {
  loadFormatState,
  readFormatState,
} from '../services/vault-format-gate.js';
import {
  readFileAtHead,
  revisionFixtures,
} from './setup/instruction-integ-helpers.js';
import {
  expectTreeMatchesList,
  filesIn,
  grantedGroups,
  groups,
  ns,
  plantUnrecordedFile,
} from './setup/placement-integ-helpers.js';

const { ObjectId } = mongoose.Types;

const BODY_PREFIX = 'reconcile-runner body of ';
const { insertRevision, deleteOwnRevisions } = revisionFixtures(BODY_PREFIX);
const body = (label: string): string => `${BODY_PREFIX}${label}`;

const seededPageIds: string[] = [];

/** Page ids in ascending order. */
function ascendingIds(count: number): mongoose.Types.ObjectId[] {
  return Array.from({ length: count }, () => new ObjectId()).sort((a, b) =>
    a.toHexString().localeCompare(b.toHexString()),
  );
}

/** Seeds a page granted to `gids`, shaped like a document GROWI writes. */
async function seedPage(
  path: string,
  gids: readonly string[],
  _id: mongoose.Types.ObjectId = new ObjectId(),
): Promise<string> {
  const revision = new ObjectId(await insertRevision(path));
  await PageModel.collection.insertOne({
    _id,
    path,
    grant: PageGrant.GRANT_USER_GROUP,
    grantedUsers: [],
    grantedGroups: grantedGroups(gids),
    revision,
    isEmpty: false,
    status: 'published',
    parent: new ObjectId(),
  });
  const id = _id.toHexString();
  seededPageIds.push(id);
  return id;
}

/**
 * Seeds pages under `root` with no revision: each is placed nowhere and has
 * no record, so it fills a reconcile chunk without writing to git.
 */
async function seedFillers(
  root: string,
  ids: readonly mongoose.Types.ObjectId[],
): Promise<void> {
  await PageModel.collection.insertMany(
    ids.map((_id, index) => ({
      _id,
      path: `${root}/filler-${index}`,
      grant: PageGrant.GRANT_PUBLIC,
      isEmpty: false,
      status: 'published',
    })),
  );
  seededPageIds.push(...ids.map((id) => id.toHexString()));
}

const movePage = async (id: string, path: string): Promise<void> => {
  await PageModel.collection.updateOne(
    { _id: new ObjectId(id) },
    { $set: { path } },
  );
};

const deletePage = async (id: string): Promise<void> => {
  await PageModel.collection.deleteOne({ _id: new ObjectId(id) });
};

async function recordExists(id: string): Promise<boolean> {
  return (await VaultPagePlacementModel.findByPageIds([id])).has(id);
}

const newRunId = (): string => new ObjectId().toHexString();

/** Runs steps until the run finishes; returns how many steps it took. */
async function runToEnd(step: () => Promise<StepResult>): Promise<number> {
  for (let steps = 1; steps <= 20; steps++) {
    // biome-ignore lint/performance/noAwaitInLoops: the steps of one run are sequential
    if ((await step()).kind === 'finished') {
      return steps;
    }
  }
  throw new Error('the run did not finish in 20 steps');
}

function reconcile(
  runId: string,
  scope: VaultReconcileScope,
  maxPages: number | null = null,
): () => Promise<StepResult> {
  return () => runReconcileStep({ runId, scope, maxPages });
}

async function runOf(runId: string) {
  const run = await VaultReconcileRunModel.findById(runId).lean().exec();
  if (run == null) {
    throw new Error(`run ${runId} not found`);
  }
  return run;
}

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'reconcile and rebuild steps (integration)',
  () => {
    beforeAll(async () => {
      await VaultPagePlacementModel.init();
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    afterAll(async () => {
      await PageModel.collection.deleteMany({
        _id: { $in: seededPageIds.map((id) => new ObjectId(id)) },
      });
      await VaultPagePlacementModel.deleteMany({ _id: { $in: seededPageIds } });
      await deleteOwnRevisions();
    });

    describe('runReconcileStep', () => {
      it('removes the files of a page deleted from the DB, in a subtree', async () => {
        const [g] = groups(1);
        const kept = await seedPage('/del/kept', [g]);
        const gone = await seedPage('/del/gone', [g]);
        await placePages([kept, gone]);
        await deletePage(gone);
        const runId = newRunId();

        await runToEnd(reconcile(runId, { kind: 'subtree', pagePath: '/del' }));

        expect(await filesIn(ns(g))).toEqual(['del/kept.md']);
        expect(await recordExists(gone)).toBe(false);
        await expectTreeMatchesList(ns(g));
        const run = await runOf(runId);
        expect(run.status).toBe('done');
        expect(run.placedPageCount).toBe(2);
      });

      it('removes the files of a page deleted from the DB, in a full reconcile', async () => {
        const [g] = groups(1);
        const gone = await seedPage('/full/gone', [g]);
        const added = await seedPage('/full/added', [g]);
        await placePages([gone]);
        await deletePage(gone);
        const runId = newRunId();

        await runToEnd(reconcile(runId, { kind: 'all' }));

        expect(await filesIn(ns(g))).toEqual(['full/added.md']);
        expect(await readFileAtHead(ns(g), 'full/added.md')).toBe(
          body('/full/added'),
        );
        expect(await recordExists(added)).toBe(true);
        await expectTreeMatchesList(ns(g));
        expect((await runOf(runId)).status).toBe('done');
      });

      it('places the root of a subtree and the pages under it, and nothing beside it', async () => {
        const [g] = groups(1);
        await seedPage('/sub', [g]);
        await seedPage('/sub/a', [g]);
        await seedPage('/sub/a/b', [g]);
        await seedPage('/subway/c', [g]);
        await seedPage('/other/d', [g]);

        await runToEnd(
          reconcile(newRunId(), { kind: 'subtree', pagePath: '/sub' }),
        );

        expect(await filesIn(ns(g))).toEqual([
          'sub.md',
          'sub/a.md',
          'sub/a/b.md',
        ]);
        await expectTreeMatchesList(ns(g));
      });

      it('places a page moved out of the subtree at its new path and one moved in at its new path', async () => {
        const [g] = groups(1);
        const movedOut = await seedPage('/mv/out', [g]);
        const movedIn = await seedPage('/elsewhere/in', [g]);
        await placePages([movedOut, movedIn]);
        await movePage(movedOut, '/elsewhere/out');
        await movePage(movedIn, '/mv/in');

        await runToEnd(
          reconcile(newRunId(), { kind: 'subtree', pagePath: '/mv' }),
        );

        expect(await filesIn(ns(g))).toEqual(['elsewhere/out.md', 'mv/in.md']);
        await expectTreeMatchesList(ns(g));
      });

      it('places only the page at the path of a page scope, including one last placed there', async () => {
        const [g] = groups(1);
        await seedPage('/one', [g]);
        await seedPage('/one/a', [g]);
        await seedPage('/one/a/b', [g]);
        const renamed = await seedPage('/one/old', [g]);
        await placePages([renamed]);
        await movePage(renamed, '/one/new');

        await runToEnd(
          reconcile(newRunId(), { kind: 'page', pagePath: '/one/a' }),
        );
        await runToEnd(
          reconcile(newRunId(), { kind: 'page', pagePath: '/one/old' }),
        );

        expect(await filesIn(ns(g))).toEqual(['one/a.md', 'one/new.md']);
        await expectTreeMatchesList(ns(g));
      });

      it('fails the run without placing anything when more pages than maxPages are in scope', async () => {
        const [g] = groups(1);
        await seedPage('/cap/a', [g]);
        await seedPage('/cap/b', [g]);
        await seedPage('/cap/c', [g]);
        const runId = newRunId();
        const scope: VaultReconcileScope = {
          kind: 'subtree',
          pagePath: '/cap',
        };

        expect(await reconcile(runId, scope, 2)()).toEqual({
          kind: 'finished',
        });

        const run = await runOf(runId);
        expect(run.status).toBe('failed');
        expect(run.failure).toEqual({ kind: 'limit-exceeded' });
        expect(await filesIn(ns(g))).toEqual([]);

        // The ended run is not resumed by its instruction coming round again.
        expect(await reconcile(runId, scope, 3)()).toEqual({
          kind: 'finished',
        });
        expect((await runOf(runId)).status).toBe('failed');
        expect(await filesIn(ns(g))).toEqual([]);

        await runToEnd(reconcile(newRunId(), scope, 3));
        expect(await filesIn(ns(g))).toEqual([
          'cap/a.md',
          'cap/b.md',
          'cap/c.md',
        ]);
      });

      it('does not count an empty page toward maxPages, as apps/app does not', async () => {
        const [g] = groups(1);
        await seedPage('/capempty', [g]);
        const emptyId = new ObjectId();
        seededPageIds.push(emptyId.toHexString());
        await PageModel.collection.insertOne({
          _id: emptyId,
          path: '/capempty/folder',
          grant: PageGrant.GRANT_PUBLIC,
          isEmpty: true,
          status: 'published',
          parent: new ObjectId(),
        });
        await seedPage('/capempty/folder/a', [g]);
        const scope: VaultReconcileScope = {
          kind: 'subtree',
          pagePath: '/capempty',
        };
        const overRunId = newRunId();
        const atLimitRunId = newRunId();

        await runToEnd(reconcile(overRunId, scope, 1));
        await runToEnd(reconcile(atLimitRunId, scope, 2));

        expect((await runOf(overRunId)).failure).toEqual({
          kind: 'limit-exceeded',
        });
        expect((await runOf(atLimitRunId)).status).toBe('done');
        expect(await filesIn(ns(g))).toEqual([
          'capempty.md',
          'capempty/folder/a.md',
        ]);
      });

      it('does not count a page deleted from the DB toward maxPages', async () => {
        const [g] = groups(1);
        await seedPage('/capdel/live', [g]);
        const gone = await seedPage('/capdel/gone', [g]);
        await placePages([gone]);
        await deletePage(gone);
        const runId = newRunId();

        await runToEnd(
          reconcile(runId, { kind: 'subtree', pagePath: '/capdel' }, 1),
        );

        expect((await runOf(runId)).status).toBe('done');
        expect(await filesIn(ns(g))).toEqual(['capdel/live.md']);
      });

      it('reads both sources over several chunks', async () => {
        const [g] = groups(1);
        const ids = ascendingIds(VAULT_PLACEMENT_BATCH_SIZE + 3);
        await seedFillers(
          '/many',
          ids.slice(0, VAULT_PLACEMENT_BATCH_SIZE - 1),
        );
        // The deleted page, read from the placement list in the first step, comes after a
        // page the pages side reads only in the second step.
        const [first, middle, gone, last] = ids.slice(-4);
        await seedPage('/many/first', [g], first);
        await seedPage('/many/middle', [g], middle);
        await seedPage('/many/gone', [g], gone);
        await seedPage('/many/last', [g], last);
        await placePages([gone.toHexString()]);
        await deletePage(gone.toHexString());
        const runId = newRunId();

        const steps = await runToEnd(
          reconcile(runId, { kind: 'subtree', pagePath: '/many' }),
        );

        expect(steps).toBeGreaterThan(1);
        expect(await filesIn(ns(g))).toEqual([
          'many/first.md',
          'many/last.md',
          'many/middle.md',
        ]);
        await expectTreeMatchesList(ns(g));
        expect((await runOf(runId)).placedPageCount).toBe(ids.length);
      });

      it('reaches the same result when a step stops halfway and the run resumes', async () => {
        const [g1, g2] = groups(2);
        const ids = ascendingIds(VAULT_PLACEMENT_BATCH_SIZE + 3);
        await seedFillers('/halt', ids.slice(0, VAULT_PLACEMENT_BATCH_SIZE));
        const [narrowedId, goneId, newId] = ids.slice(-3);
        const narrowed = await seedPage('/halt/narrowed', [g1, g2], narrowedId);
        const gone = await seedPage('/halt/gone', [g1], goneId);
        await seedPage('/halt/new', [g2], newId);
        await placePages([narrowed, gone]);
        await PageModel.collection.updateOne(
          { _id: new ObjectId(narrowed) },
          { $set: { grantedGroups: grantedGroups([g1]) } },
        );
        await deletePage(gone);
        const runId = newRunId();
        const scope: VaultReconcileScope = {
          kind: 'subtree',
          pagePath: '/halt',
        };
        vi.spyOn(VaultPagePlacementModel, 'narrow').mockRejectedValueOnce(
          new Error('stopped before narrow'),
        );

        // The first chunk holds only fillers, which need no narrowing.
        expect(await reconcile(runId, scope)()).toEqual({ kind: 'continue' });
        const afterFirstChunk = await runOf(runId);
        await expect(reconcile(runId, scope)()).rejects.toThrow(
          'stopped before narrow',
        );
        const afterStop = await runOf(runId);
        expect(afterStop.afterId).toBe(afterFirstChunk.afterId);
        expect(afterStop.placedPageCount).toBe(afterFirstChunk.placedPageCount);

        await runToEnd(reconcile(runId, scope));

        expect(await filesIn(ns(g1))).toEqual(['halt/narrowed.md']);
        expect(await filesIn(ns(g2))).toEqual(['halt/new.md']);
        expect(await recordExists(gone)).toBe(false);
        await expectTreeMatchesList(ns(g1), ns(g2));
        const run = await runOf(runId);
        expect(run.status).toBe('done');
        expect(run.placedPageCount).toBe(ids.length);
      });
    });

    describe('runRebuildStep', () => {
      it('wipes the vault once, writes the format version and places every page', async () => {
        const [g, gStale, gLater] = groups(3);
        await VaultSyncStateModel.setContentFormatVersion(
          VAULT_PLACEMENT_FORMAT_VERSION - 1,
        );
        await loadFormatState();
        expect(readFormatState().kind).toBe('rebuild-required');
        await seedPage('/rebuild/a', [g]);
        await plantUnrecordedFile(ns(gStale), 'stale.md');
        const runId = newRunId();
        // Stops the first step after the wipe, before any page is read.
        vi.spyOn(PageModel, 'findRecordsAfter').mockRejectedValueOnce(
          new Error('stopped after the wipe'),
        );
        await expect(runRebuildStep({ runId })).rejects.toThrow(
          'stopped after the wipe',
        );
        expect(await filesIn(ns(gStale))).toEqual([]);
        expect(readFormatState().kind).toBe('ready');

        await plantUnrecordedFile(ns(gLater), 'later.md');
        await runToEnd(() => runRebuildStep({ runId }));

        expect(await filesIn(ns(gLater))).toEqual(['later.md']);
        expect(await readFileAtHead(ns(g), 'rebuild/a.md')).toBe(
          body('/rebuild/a'),
        );
        await expectTreeMatchesList(ns(g));
        expect(
          (await VaultSyncStateModel.getSingleton())?.contentFormatVersion,
        ).toBe(VAULT_PLACEMENT_FORMAT_VERSION);
        const run = await runOf(runId);
        expect(run.status).toBe('done');
        expect(run.isRebuild).toBe(true);
        expect(run.scope).toEqual({ kind: 'all' });
      });

      it('wipes again when the run stopped before recording its wipe', async () => {
        const [g, gBetween] = groups(2);
        await seedPage('/rewipe/a', [g]);
        const runId = newRunId();
        vi.spyOn(VaultReconcileRunModel, 'markWiped').mockRejectedValueOnce(
          new Error('stopped before recording the wipe'),
        );
        await expect(runRebuildStep({ runId })).rejects.toThrow(
          'stopped before recording the wipe',
        );

        await plantUnrecordedFile(ns(gBetween), 'between.md');
        await runToEnd(() => runRebuildStep({ runId }));

        expect(await filesIn(ns(gBetween))).toEqual([]);
        expect(await filesIn(ns(g))).toEqual(['rewipe/a.md']);
        expect((await runOf(runId)).status).toBe('done');
      });
    });
  },
);
