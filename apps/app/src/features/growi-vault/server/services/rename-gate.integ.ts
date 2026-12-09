import { PageGrant } from '@growi/core';
import mongoose, { Types } from 'mongoose';

import { getInstance } from '^/test/setup/crowi';
import { resumeRenameToTheEnd } from '^/test/setup/resume-rename-to-the-end';

import {
  PageActionStage,
  type PageActionStage as PageActionStageType,
  PageActionType,
  type PageActionType as PageActionTypeType,
} from '~/interfaces/page-operation';
import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import PageOperation from '~/server/models/page-operation';

import {
  type Admission,
  createRenameGate,
  RENAME_STUCK_GRACE_MS,
  type RenameGate,
} from './rename-gate';

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const P = `/rename-gate-integ-${WORKER_ID}`;
const FROM = `${P}/from`;
const TO = `${P}/to`;

const ONE_MINUTE_MS = 60 * 1000;

let crowi: Crowi;
let Page: PageModel;
let gate: RenameGate;

const createPage = async (path: string): Promise<string> => {
  const page = await Page.create({ path, grant: PageGrant.GRANT_PUBLIC });
  return page._id.toString();
};

const createRename = async ({
  fromPath = FROM,
  toPath = TO,
  actionType = PageActionType.Rename,
  actionStage = PageActionStage.Sub,
  expiresInMs = 10 * 1000,
  changedPageIds = [],
}: {
  fromPath?: string;
  toPath?: string;
  actionType?: PageActionTypeType;
  actionStage?: PageActionStageType;
  expiresInMs?: number;
  changedPageIds?: ReadonlyArray<string>;
} = {}): Promise<Types.ObjectId> => {
  const op = await PageOperation.create({
    actionType,
    actionStage,
    fromPath,
    toPath,
    page: { _id: new Types.ObjectId(), path: fromPath },
    user: { _id: new Types.ObjectId() },
    unprocessableExpiryDate: new Date(Date.now() + expiresInMs),
    changedPageIds: changedPageIds.map((id) => new Types.ObjectId(id)),
  });
  return op._id;
};

const changedPageIdsOf = async (opId: Types.ObjectId): Promise<string[]> => {
  const op = await PageOperation.findById(opId).lean();
  return (op?.changedPageIds ?? []).map((id) => id.toString());
};

// Finishes the rename (moves the page, then drops the record) right before
// the gate tries to record the page on it.
const finishRenameOnNextRecord = (pageId: string, opId: Types.ObjectId) => {
  const originalUpdateOne = PageOperation.updateOne.bind(PageOperation);
  vi.spyOn(PageOperation, 'updateOne').mockImplementationOnce(
    (...args: Parameters<typeof PageOperation.updateOne>) => {
      const query = originalUpdateOne(...args);
      const exec = query.exec.bind(query);
      query.exec = async () => {
        await Page.updateOne({ _id: pageId }, { path: `${TO}/child` });
        await PageOperation.deleteOne({ _id: opId });
        return exec();
      };
      return query;
    },
  );
};

beforeAll(async () => {
  crowi = await getInstance();
  Page = mongoose.model<PageDocument, PageModel>('Page');
  gate = createRenameGate();
});

afterEach(async () => {
  const prefix = new RegExp(`^${P}(/|$)`);
  await PageOperation.deleteMany({ fromPath: prefix });
  await Page.deleteMany({ path: prefix });
});

describe('RenameGate.admit', () => {
  describe('a page in the range of a running rename', () => {
    it.each([
      ['the old path', `${FROM}/child`],
      ['the new path', `${TO}/deep/child`],
    ])('is held and recorded when it sits under %s', async (_, pagePath) => {
      const pageId = await createPage(pagePath);
      const opId = await createRename();

      const admission = await gate.admit(pageId);

      expect(admission).toEqual({
        kind: 'held',
        pagePath,
        renames: [{ fromPath: FROM, toPath: TO }],
      });
      expect(await changedPageIdsOf(opId)).toEqual([pageId]);
    });

    it('stays held when admitted twice, and is recorded only once', async () => {
      const pageId = await createPage(`${FROM}/child`);
      const opId = await createRename();

      await gate.admit(pageId);
      const second = await gate.admit(pageId);

      expect(second.kind).toBe('held');
      expect(await changedPageIdsOf(opId)).toEqual([pageId]);
    });

    it('is held while the expiry has passed by less than the grace', async () => {
      const pageId = await createPage(`${FROM}/child`);
      const opId = await createRename({
        expiresInMs: -(RENAME_STUCK_GRACE_MS - ONE_MINUTE_MS),
      });

      const admission = await gate.admit(pageId);

      expect(admission.kind).toBe('held');
      expect(await changedPageIdsOf(opId)).toEqual([pageId]);
    });

    it('is held by every running rename whose range contains it', async () => {
      const pageId = await createPage(`${FROM}/child`);
      const outerId = await createRename({ fromPath: P, toPath: '/elsewhere' });
      const innerId = await createRename();

      const admission = await gate.admit(pageId);

      expect(admission.kind).toBe('held');
      expect(admission.kind === 'held' && admission.renames).toEqual(
        expect.arrayContaining([
          { fromPath: P, toPath: '/elsewhere' },
          { fromPath: FROM, toPath: TO },
        ]),
      );
      expect(await changedPageIdsOf(outerId)).toEqual([pageId]);
      expect(await changedPageIdsOf(innerId)).toEqual([pageId]);
    });
  });

  describe('a page that is written at its current path', () => {
    it.each([
      [
        'the rename expired longer ago than the grace',
        { expiresInMs: -(RENAME_STUCK_GRACE_MS + ONE_MINUTE_MS) },
      ],
      [
        'the rename is still in its Main stage',
        { actionStage: PageActionStage.Main },
      ],
      [
        'the running operation is not a rename',
        { actionType: PageActionType.Duplicate },
      ],
    ])('is written when %s', async (_, renameOverrides) => {
      const pageId = await createPage(`${FROM}/child`);
      const opId = await createRename(renameOverrides);

      const admission = await gate.admit(pageId);

      expect(admission).toEqual({ kind: 'write', pagePath: `${FROM}/child` });
      expect(await changedPageIdsOf(opId)).toEqual([]);
    });

    it('is written when it is outside the range', async () => {
      const rootId = await createPage(FROM);
      const prefixSiblingId = await createPage(`${FROM}-x/child`);
      const unrelatedId = await createPage(`${P}/other/child`);
      const opId = await createRename();

      expect(await gate.admit(rootId)).toEqual({
        kind: 'write',
        pagePath: FROM,
      });
      expect(await gate.admit(prefixSiblingId)).toEqual({
        kind: 'write',
        pagePath: `${FROM}-x/child`,
      });
      expect(await gate.admit(unrelatedId)).toEqual({
        kind: 'write',
        pagePath: `${P}/other/child`,
      });
      expect(await changedPageIdsOf(opId)).toEqual([]);
    });
  });

  describe('a rename that finishes while the page is being admitted', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('is written at the path the page moved to', async () => {
      const pageId = await createPage(`${FROM}/child`);
      finishRenameOnNextRecord(pageId, await createRename());

      const admission = await gate.admit(pageId);

      expect(admission).toEqual({ kind: 'write', pagePath: `${TO}/child` });
    });
  });

  describe('a page that is not in the DB', () => {
    it('is gone for an id no page has', async () => {
      await createRename();

      expect(await gate.admit(new Types.ObjectId().toString())).toEqual({
        kind: 'gone',
      });
    });

    it('is gone for a string that is not a page id', async () => {
      expect(await gate.admit('not-an-object-id')).toEqual({ kind: 'gone' });
    });
  });
});

describe('RenameGate.admitMany', () => {
  const readPages = async (
    ids: ReadonlyArray<string>,
  ): Promise<{ id: string; path: string }[]> => {
    const pages = await Page.find({ _id: { $in: ids } }, { path: 1 }).lean();
    return ids.flatMap((id) => {
      const page = pages.find((p) => p._id.toString() === id);
      return page == null ? [] : [{ id, path: page.path }];
    });
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('decides a mixed list the same way as admitting each page on its own', async () => {
    const underFromId = await createPage(`${FROM}/child`);
    const underToId = await createPage(`${TO}/deep/child`);
    const renameRootId = await createPage(FROM);
    const prefixSiblingId = await createPage(`${FROM}-x/child`);
    const unrelatedId = await createPage(`${P}/other/child`);
    const stuckRangeId = await createPage(`${P}/stuck/child`);
    const mainStageRangeId = await createPage(`${P}/main/child`);
    const topLevelId = await createPage(P);
    const underNestedId = await createPage(`${FROM}/sub/child`);
    await createRename();
    await createRename({ fromPath: `${FROM}/sub`, toPath: `${P}/sub-to` });
    await createRename({
      fromPath: `${P}/stuck`,
      toPath: `${P}/stuck-to`,
      expiresInMs: -(RENAME_STUCK_GRACE_MS + ONE_MINUTE_MS),
    });
    await createRename({
      fromPath: `${P}/main`,
      toPath: `${P}/main-to`,
      actionStage: PageActionStage.Main,
    });
    const ids = [
      underFromId,
      underToId,
      renameRootId,
      prefixSiblingId,
      unrelatedId,
      stuckRangeId,
      mainStageRangeId,
      topLevelId,
      underNestedId,
    ];

    const batch = await gate.admitMany(await readPages(ids));

    const oneByOne = new Map<string, Admission>();
    for (const id of ids) {
      // biome-ignore lint/performance/noAwaitInLoops: one admission at a time is the reference behavior
      oneByOne.set(id, await gate.admit(id));
    }
    expect(batch).toEqual(oneByOne);
    expect(batch.get(underFromId)?.kind).toBe('held');
    expect(batch.get(underToId)?.kind).toBe('held');
    const nested = batch.get(underNestedId);
    expect(nested?.kind === 'held' && nested.renames).toEqual(
      expect.arrayContaining([
        { fromPath: FROM, toPath: TO },
        { fromPath: `${FROM}/sub`, toPath: `${P}/sub-to` },
      ]),
    );
    expect(batch.get(stuckRangeId)).toEqual({
      kind: 'write',
      pagePath: `${P}/stuck/child`,
    });
  });

  it('records the held pages of the list on each rename with a single update', async () => {
    const underFromIds = await Promise.all([
      createPage(`${FROM}/a`),
      createPage(`${FROM}/b`),
      createPage(`${TO}/c`),
    ]);
    const underOtherId = await createPage(`${P}/other/child`);
    const unrelatedId = await createPage(`${P}/unrelated/child`);
    const opId = await createRename();
    const otherOpId = await createRename({
      fromPath: `${P}/other`,
      toPath: `${P}/other-to`,
    });
    const updateOne = vi.spyOn(PageOperation, 'updateOne');

    const batch = await gate.admitMany(
      await readPages([...underFromIds, underOtherId, unrelatedId]),
    );

    const updatesOf = (id: Types.ObjectId): number =>
      updateOne.mock.calls.filter(
        ([filter]) => String(filter?._id) === String(id),
      ).length;
    expect(updatesOf(opId)).toBe(1);
    expect(updatesOf(otherOpId)).toBe(1);
    expect(new Set(await changedPageIdsOf(opId))).toEqual(
      new Set(underFromIds),
    );
    expect(await changedPageIdsOf(otherOpId)).toEqual([underOtherId]);
    expect(batch.get(unrelatedId)).toEqual({
      kind: 'write',
      pagePath: `${P}/unrelated/child`,
    });
  });

  it('records a page listed twice, or admitted twice, only once', async () => {
    const pageId = await createPage(`${FROM}/child`);
    const opId = await createRename();
    const pages = await readPages([pageId]);

    await gate.admitMany([...pages, ...pages]);
    const second = await gate.admitMany(pages);

    expect(second.get(pageId)?.kind).toBe('held');
    expect(await changedPageIdsOf(opId)).toEqual([pageId]);
  });

  it('returns nothing for an empty list', async () => {
    expect((await gate.admitMany([])).size).toBe(0);
  });

  describe('a page whose path changed after the caller read it', () => {
    it('is written at the path it moved to when the rename finishes during the batch', async () => {
      const pageId = await createPage(`${FROM}/child`);
      const pages = await readPages([pageId]);
      finishRenameOnNextRecord(pageId, await createRename());

      const admissions = await gate.admitMany(pages);

      expect(admissions.get(pageId)).toEqual({
        kind: 'write',
        pagePath: `${TO}/child`,
      });
    });

    it('is written at the path it moved to when the rename finished before the batch', async () => {
      const pageId = await createPage(`${FROM}/child`);
      const pages = await readPages([pageId]);
      await Page.updateOne({ _id: pageId }, { path: `${TO}/child` });

      const admissions = await gate.admitMany(pages);

      expect(admissions.get(pageId)).toEqual({
        kind: 'write',
        pagePath: `${TO}/child`,
      });
    });

    it('is held when it moved into the range of a running rename', async () => {
      const pageId = await createPage(`${P}/outside/child`);
      const pages = await readPages([pageId]);
      await Page.updateOne({ _id: pageId }, { path: `${FROM}/child` });
      const opId = await createRename();

      const admissions = await gate.admitMany(pages);

      expect(admissions.get(pageId)).toEqual({
        kind: 'held',
        pagePath: `${FROM}/child`,
        renames: [{ fromPath: FROM, toPath: TO }],
      });
      expect(await changedPageIdsOf(opId)).toEqual([pageId]);
    });

    it('is gone when it was deleted', async () => {
      const pageId = await createPage(`${P}/other/child`);
      const pages = await readPages([pageId]);
      await Page.deleteOne({ _id: pageId });

      const admissions = await gate.admitMany(pages);

      expect(admissions.get(pageId)).toEqual({ kind: 'gone' });
    });
  });

  it('is gone for a string that is not a page id', async () => {
    const admissions = await gate.admitMany([
      { id: 'not-an-object-id', path: `${P}/x` },
    ]);

    expect(admissions.get('not-an-object-id')).toEqual({ kind: 'gone' });
  });
});

describe('RenameGate.takeOverStuckChanges and releaseTakenOver', () => {
  const STOPPED_MS = -(RENAME_STUCK_GRACE_MS + ONE_MINUTE_MS);
  const newPageId = (): string => new Types.ObjectId().toString();
  const sorted = (ids: ReadonlyArray<string>): string[] => [...ids].sort();
  const takenOverPageIds = async (): Promise<ReadonlyArray<string>> =>
    (await gate.takeOverStuckChanges()).pageIds;

  it('returns the held pages of stopped renames only, with those renames', async () => {
    const [stopped, withinGrace, running, mainStage, otherAction] = [
      newPageId(),
      newPageId(),
      newPageId(),
      newPageId(),
      newPageId(),
    ];
    const stoppedId = await createRename({
      expiresInMs: STOPPED_MS,
      changedPageIds: [stopped],
    });
    await createRename({
      fromPath: `${P}/grace`,
      toPath: `${P}/grace-to`,
      expiresInMs: -ONE_MINUTE_MS,
      changedPageIds: [withinGrace],
    });
    await createRename({
      fromPath: `${P}/running`,
      toPath: `${P}/running-to`,
      changedPageIds: [running],
    });
    await createRename({
      fromPath: `${P}/main`,
      toPath: `${P}/main-to`,
      actionStage: PageActionStage.Main,
      expiresInMs: STOPPED_MS,
      changedPageIds: [mainStage],
    });
    await createRename({
      fromPath: `${P}/dup`,
      toPath: `${P}/dup-to`,
      actionType: PageActionType.Duplicate,
      expiresInMs: STOPPED_MS,
      changedPageIds: [otherAction],
    });

    expect(await gate.takeOverStuckChanges()).toEqual({
      pageIds: [stopped],
      renameIds: [stoppedId.toString()],
    });
  });

  it('returns each page once when several stopped renames hold it', async () => {
    const [a, b, c] = [newPageId(), newPageId(), newPageId()];
    await createRename({ expiresInMs: STOPPED_MS, changedPageIds: [a, b] });
    await createRename({
      fromPath: `${P}/other`,
      toPath: `${P}/other-to`,
      expiresInMs: STOPPED_MS,
      changedPageIds: [b, c],
    });

    expect(sorted(await takenOverPageIds())).toEqual(sorted([a, b, c]));
  });

  it('no longer returns the released pages, and keeps the ones not released', async () => {
    const [written, failed] = [newPageId(), newPageId()];
    const opId = await createRename({
      expiresInMs: STOPPED_MS,
      changedPageIds: [written, failed],
    });

    const { renameIds } = await gate.takeOverStuckChanges();
    await gate.releaseTakenOver({ pageIds: [written], renameIds });

    expect(await takenOverPageIds()).toEqual([failed]);
    expect(await changedPageIdsOf(opId)).toEqual([failed]);
  });

  it('releases a page from every stopped rename taken over that holds it', async () => {
    const pageId = newPageId();
    const first = await createRename({
      expiresInMs: STOPPED_MS,
      changedPageIds: [pageId],
    });
    const second = await createRename({
      fromPath: `${P}/other`,
      toPath: `${P}/other-to`,
      expiresInMs: STOPPED_MS,
      changedPageIds: [pageId],
    });

    const { renameIds } = await gate.takeOverStuckChanges();
    await gate.releaseTakenOver({ pageIds: [pageId], renameIds });

    expect(await changedPageIdsOf(first)).toEqual([]);
    expect(await changedPageIdsOf(second)).toEqual([]);
    expect(await takenOverPageIds()).toEqual([]);
  });

  it('leaves the page on a rename that stopped after the take-over', async () => {
    const pageId = newPageId();
    const stoppedId = await createRename({
      expiresInMs: STOPPED_MS,
      changedPageIds: [pageId],
    });
    const laterId = await createRename({
      fromPath: `${P}/running`,
      toPath: `${P}/running-to`,
      changedPageIds: [pageId],
    });

    const { renameIds } = await gate.takeOverStuckChanges();
    await PageOperation.updateOne(
      { _id: laterId },
      { unprocessableExpiryDate: new Date(Date.now() + STOPPED_MS) },
    );
    await gate.releaseTakenOver({ pageIds: [pageId], renameIds });

    expect(await changedPageIdsOf(stoppedId)).toEqual([]);
    // Its hold may cover a change made after the page was taken over.
    expect(await changedPageIdsOf(laterId)).toEqual([pageId]);
  });

  it('leaves the page on a stopped rename that resumed after the take-over', async () => {
    const pageId = newPageId();
    const opId = await createRename({
      expiresInMs: STOPPED_MS,
      changedPageIds: [pageId],
    });

    const takenOver = await gate.takeOverStuckChanges();
    expect(takenOver.pageIds).toEqual([pageId]);
    await PageOperation.updateOne(
      { _id: opId },
      { unprocessableExpiryDate: new Date(Date.now() + 10 * 1000) },
    );
    await gate.releaseTakenOver(takenOver);

    // The resumed rename writes the page again when it ends.
    expect(await changedPageIdsOf(opId)).toEqual([pageId]);
  });

  it('changes nothing when releasing pages no stopped rename taken over holds', async () => {
    const pageId = newPageId();
    const opId = await createRename({
      expiresInMs: STOPPED_MS,
      changedPageIds: [pageId],
    });

    const { renameIds } = await gate.takeOverStuckChanges();
    await gate.releaseTakenOver({ pageIds: [newPageId()], renameIds });
    await gate.releaseTakenOver({ pageIds: [pageId], renameIds: [] });

    expect(await changedPageIdsOf(opId)).toEqual([pageId]);
  });
});

describe('RenameGate.renamesCovering', () => {
  const STOPPED_EXPIRY_MS = -(RENAME_STUCK_GRACE_MS + ONE_MINUTE_MS);

  it('returns the running and the stopped renames whose range the path is in, from either side', async () => {
    await createRename({ fromPath: FROM, toPath: TO });
    await createRename({
      fromPath: `${P}/stopped-from`,
      toPath: `${FROM}/sub`,
      expiresInMs: STOPPED_EXPIRY_MS,
    });

    const renames = await gate.renamesCovering(`${FROM}/sub/x`);

    expect(renames).toHaveLength(2);
    expect(renames).toEqual(
      expect.arrayContaining([
        { fromPath: FROM, toPath: TO },
        { fromPath: `${P}/stopped-from`, toPath: `${FROM}/sub` },
      ]),
    );
  });

  it('returns a stopped rename for a page at its new path', async () => {
    await createRename({ expiresInMs: STOPPED_EXPIRY_MS });

    expect(await gate.renamesCovering(`${TO}/x`)).toEqual([
      { fromPath: FROM, toPath: TO },
    ]);
  });

  it.each([
    ['the renamed page itself', FROM],
    ['a sibling sharing the prefix', `${FROM}X/x`],
    ['a page elsewhere', `${P}/elsewhere/x`],
  ])('returns no rename for %s', async (_, pagePath) => {
    await createRename({ expiresInMs: STOPPED_EXPIRY_MS });

    expect(await gate.renamesCovering(pagePath)).toEqual([]);
  });

  it.each([
    [
      'a rename still renaming the page itself',
      { actionStage: PageActionStage.Main },
    ],
    ['another kind of operation', { actionType: PageActionType.Duplicate }],
  ])('returns no rename for %s', async (_, record) => {
    await createRename(record);

    expect(await gate.renamesCovering(`${FROM}/x`)).toEqual([]);
  });
});

describe('RenameGate.renamesOver', () => {
  it('returns the running and the stopped renames over the path, on either side, and records nothing', async () => {
    const runningId = await createRename();
    await createRename({
      fromPath: `${P}/stopped`,
      toPath: `${FROM}/moved`,
      expiresInMs: -(RENAME_STUCK_GRACE_MS + ONE_MINUTE_MS),
    });
    await createRename({ fromPath: `${P}/other`, toPath: `${P}/other-to` });
    await createRename({
      fromPath: FROM,
      toPath: `${P}/main-to`,
      actionStage: PageActionStage.Main,
    });

    const renames = await gate.renamesOver(`${FROM}/moved/child`);

    expect(
      [...renames].sort((a, b) => a.fromPath.localeCompare(b.fromPath)),
    ).toEqual([
      { fromPath: FROM, toPath: TO },
      { fromPath: `${P}/stopped`, toPath: `${FROM}/moved` },
    ]);
    expect(await changedPageIdsOf(runningId)).toEqual([]);
  });

  it('returns nothing for the renamed page itself or a path outside every range', async () => {
    await createRename();

    expect(await gate.renamesOver(FROM)).toEqual([]);
    expect(await gate.renamesOver(`${P}/fromage`)).toEqual([]);
  });
});

describe('a stopped rename that is resumed', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is resumed, and holds a page in its range from its first batch', async () => {
    const parent = await Page.create({ path: P, parent: null, isEmpty: true });
    const target = await Page.create({
      path: TO,
      parent: parent._id,
      grant: PageGrant.GRANT_PUBLIC,
    });
    const child = await Page.create({
      path: `${FROM}/child`,
      parent: target._id,
      grant: PageGrant.GRANT_PUBLIC,
    });
    const pageOp = await PageOperation.create({
      actionType: PageActionType.Rename,
      actionStage: PageActionStage.Sub,
      fromPath: FROM,
      toPath: TO,
      page: { ...target.toObject(), path: FROM },
      user: { _id: new Types.ObjectId() },
      options: {},
      unprocessableExpiryDate: new Date(
        Date.now() - (RENAME_STUCK_GRACE_MS + ONE_MINUTE_MS),
      ),
    });
    // Admit the page while the resume waits on writing its first batch,
    // before the page moves.
    let admissionDuringFirstBatch: Admission | undefined;
    const bulkWrite = Page.bulkWrite.bind(Page);
    vi.spyOn(Page, 'bulkWrite').mockImplementationOnce(async (...args) => {
      admissionDuringFirstBatch = await gate.admit(child._id.toString());
      return bulkWrite(...args);
    });

    await resumeRenameToTheEnd(crowi, target, pageOp);

    expect(await PageOperation.exists({ _id: pageOp._id })).toBeNull();

    expect(admissionDuringFirstBatch).toEqual({
      kind: 'held',
      pagePath: `${FROM}/child`,
      renames: [{ fromPath: FROM, toPath: TO }],
    });
  });

  it('is still resumed when its expiry cannot be extended', async () => {
    const parent = await Page.create({ path: P, parent: null, isEmpty: true });
    const target = await Page.create({
      path: TO,
      parent: parent._id,
      grant: PageGrant.GRANT_PUBLIC,
    });
    const child = await Page.create({
      path: `${FROM}/child`,
      parent: target._id,
      grant: PageGrant.GRANT_PUBLIC,
    });
    const pageOp = await PageOperation.create({
      actionType: PageActionType.Rename,
      actionStage: PageActionStage.Sub,
      fromPath: FROM,
      toPath: TO,
      page: { ...target.toObject(), path: FROM },
      user: { _id: new Types.ObjectId() },
      options: {},
      unprocessableExpiryDate: new Date(
        Date.now() - (RENAME_STUCK_GRACE_MS + ONE_MINUTE_MS),
      ),
    });
    vi.spyOn(PageOperation, 'extendExpiryDate').mockRejectedValueOnce(
      new Error('db down'),
    );

    await resumeRenameToTheEnd(crowi, target, pageOp);

    expect(await PageOperation.exists({ _id: pageOp._id })).toBeNull();

    expect((await Page.findById(child._id))?.path).toBe(`${TO}/child`);
  });
});
