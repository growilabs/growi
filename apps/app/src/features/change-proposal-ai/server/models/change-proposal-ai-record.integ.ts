import mongoose from 'mongoose';

import { up as createIndexes } from '~/migrations/20261209120000-add-change-proposal-ai-indexes';
import { prisma } from '~/utils/prisma';

import {
  CANCELLED_TTL_SECONDS,
  CONFIRM_LEASE_MS,
  HELD_DRAFT_TTL_SECONDS,
} from './change-proposal-ai-record';
import type { CreateRecordInput, NewDraftOperation } from './types';

// 2 callers rarely overlap enough to expose a split read/write, so each round
// fires CONCURRENCY callers and repeats ROUNDS times.
const CONCURRENCY = 12;
const ROUNDS = 20;

const newObjectId = (): string => new mongoose.Types.ObjectId().toString();

// Fixtures are scoped to requesters minted here, so cleanup never touches
// documents another integration file created in the same per-worker database.
const requesterIds: string[] = [];
const newRequester = (): string => {
  const id = newObjectId();
  requesterIds.push(id);
  return id;
};

const PAGE_ID = newObjectId();
const REVISION_ID = newObjectId();

const editOp = (isAiSuggestion = false): NewDraftOperation => ({
  type: 'edit',
  page: { id: PAGE_ID, path: '/ai-integ/a' },
  baseRevisionId: REVISION_ID,
  body: 'new\n',
  isAiSuggestion,
  narrowerReadPageIds: [],
});
const createOp = (isAiSuggestion = true): NewDraftOperation => ({
  type: 'create',
  path: '/ai-integ/new',
  body: 'created',
  isAiSuggestion,
  narrowerReadPageIds: [],
});

const common = () => ({
  requester: newRequester(),
  threadId: `thread-${newObjectId()}`,
  runId: `run-${newObjectId()}`,
  summary: 'summary',
  modelLabel: 'model-x',
  readPages: [{ pageId: PAGE_ID, path: '/ai-integ/a' }],
});

const heldInput = (
  overrides: Partial<Extract<CreateRecordInput, { state: 'held' }>> = {},
): CreateRecordInput => ({
  ...common(),
  state: 'held',
  holdReasons: ['ai-suggested-target'],
  operations: [editOp(), createOp()],
  ...overrides,
});

const proposedInput = (
  overrides: Partial<Extract<CreateRecordInput, { state: 'proposed' }>> = {},
): CreateRecordInput => ({
  ...common(),
  state: 'proposed',
  proposalId: newObjectId(),
  aiSuggestedOperationKeys: [],
  ...overrides,
});

const rawRecord = (id: string) =>
  mongoose.connection
    .collection('changeproposalairecords')
    .findOne({ _id: new mongoose.Types.ObjectId(id) });

const countTrue = (results: readonly boolean[]): number =>
  results.filter((r) => r).length;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

describe('ChangeProposalAiRecord model (Prisma extension)', () => {
  beforeAll(async () => {
    // Locally (MongoMemoryServer) no migration runs; in CI this is a no-op.
    await createIndexes(mongoose.connection.db);
  });

  afterAll(async () => {
    await prisma.changeproposalairecords.deleteMany({
      where: { requester: { in: requesterIds } },
    });
  });

  describe('createRecord', () => {
    it('stores a held draft with random operation keys and an expiry, and reads it back for its requester', async () => {
      const now = new Date();
      const input = heldInput();
      const created = await prisma.changeproposalairecords.createRecord(
        input,
        now,
      );

      const found = await prisma.changeproposalairecords.findDraftForRequester(
        created._id,
        input.requester,
      );

      expect(found?.state).toBe('held');
      expect(found?.holdReasons).toStrictEqual(['ai-suggested-target']);
      expect(found?.operations?.map((op) => op.type)).toStrictEqual([
        'edit',
        'create',
      ]);
      const keys = found?.operations?.map((op) => op.key) ?? [];
      expect(new Set(keys).size).toBe(2);
      expect(found?.aiSuggestedOperationKeys).toStrictEqual([keys[1]]);
      expect(found?.operations?.[0]).toMatchObject({
        type: 'edit',
        page: { id: PAGE_ID, path: '/ai-integ/a' },
        baseRevisionId: REVISION_ID,
        body: 'new\n',
      });
      expect(found?.expiresAt?.getTime()).toBe(
        now.getTime() + HELD_DRAFT_TTL_SECONDS * 1000,
      );
      expect(found?.readPages).toStrictEqual([
        { pageId: PAGE_ID, path: '/ai-integ/a' },
      ]);
    });

    it('does not store the base text of an edit in the held draft document', async () => {
      const created = await prisma.changeproposalairecords.createRecord(
        heldInput(),
        new Date(),
      );

      const raw = await rawRecord(created._id);

      expect(raw?.operations).toHaveLength(2);
      for (const op of raw?.operations ?? []) {
        expect(op).not.toHaveProperty('normalizedBase');
      }
    });

    it('does not return a held draft to another user', async () => {
      const created = await prisma.changeproposalairecords.createRecord(
        heldInput(),
      );

      expect(
        await prisma.changeproposalairecords.findDraftForRequester(
          created._id,
          newObjectId(),
        ),
      ).toBeNull();
    });

    it('returns null instead of throwing for a malformed id', async () => {
      expect(
        await prisma.changeproposalairecords.findDraftForRequester(
          'not-an-id',
          newObjectId(),
        ),
      ).toBeNull();
      expect(
        await prisma.changeproposalairecords.beginConfirm(
          'not-an-id',
          newObjectId(),
          new Date(),
        ),
      ).toBe(false);
    });

    it('writes expiresAt only on a held draft, so the TTL index never removes a proposed record', async () => {
      const held = await prisma.changeproposalairecords.createRecord(
        heldInput(),
      );
      const proposed = await prisma.changeproposalairecords.createRecord(
        proposedInput(),
      );

      const ttl = (
        await mongoose.connection
          .collection('changeproposalairecords')
          .indexes()
      ).find((index) => index.expireAfterSeconds != null);
      expect(ttl?.key).toEqual({ expiresAt: 1 });

      const rawHeld = await rawRecord(held._id);
      const rawProposed = await rawRecord(proposed._id);
      expect(rawHeld?.expiresAt).toBeInstanceOf(Date);
      expect(rawHeld).not.toHaveProperty('proposalId');
      expect(rawProposed).not.toHaveProperty('expiresAt');
      expect(rawProposed?.operations ?? []).toStrictEqual([]);
      expect(rawProposed?.proposalId).toBeInstanceOf(mongoose.Types.ObjectId);
    });

    it('saves several records without proposalId and refuses a second record with the same proposalId', async () => {
      await prisma.changeproposalairecords.createRecord(heldInput());
      await prisma.changeproposalairecords.createRecord(heldInput());
      const proposalId = newObjectId();
      await prisma.changeproposalairecords.createRecord(
        proposedInput({ proposalId }),
      );

      await expect(
        prisma.changeproposalairecords.createRecord(
          proposedInput({ proposalId }),
        ),
      ).rejects.toMatchObject({ code: 'P2002' });
    });

    it('stores basedOn on both proposed and held records and reads it back', async () => {
      const basedOn = {
        proposalId: newObjectId(),
        relation: 'rework',
        operationKeys: ['k-1', 'k-2'],
      } as const;
      const proposed = await prisma.changeproposalairecords.createRecord(
        proposedInput({ basedOn }),
      );
      const held = await prisma.changeproposalairecords.createRecord(
        heldInput({ basedOn }),
      );

      expect(
        (
          await prisma.changeproposalairecords.findProposedRecord(
            proposed.proposalId ?? '',
          )
        )?.basedOn,
      ).toStrictEqual(basedOn);
      expect(
        (
          await prisma.changeproposalairecords.findDraftForRequester(
            held._id,
            held.requester,
          )
        )?.basedOn,
      ).toStrictEqual(basedOn);
    });

    it('counts the records of one run', async () => {
      const runId = `run-${newObjectId()}`;
      await prisma.changeproposalairecords.createRecord(heldInput({ runId }));
      await prisma.changeproposalairecords.createRecord(
        proposedInput({ runId }),
      );

      expect(await prisma.changeproposalairecords.countByRun(runId)).toBe(2);
    });
  });

  describe('state transitions', () => {
    it('lets exactly one of many concurrent beginConfirm calls win, every round', async () => {
      for (let round = 0; round < ROUNDS; round++) {
        // biome-ignore lint/performance/noAwaitInLoops: rounds must not overlap
        const draft = await prisma.changeproposalairecords.createRecord(
          heldInput(),
        );
        const now = new Date();

        const results = await Promise.all(
          Array.from({ length: CONCURRENCY }, () =>
            prisma.changeproposalairecords.beginConfirm(
              draft._id,
              draft.requester,
              now,
            ),
          ),
        );

        expect(countTrue(results), `round ${round}`).toBe(1);
      }
    });

    it('moves updatedAt forward and sets a lease on beginConfirm', async () => {
      const draft = await prisma.changeproposalairecords.createRecord(
        heldInput(),
      );
      // updatedAt has millisecond precision
      await sleep(20);
      const now = new Date();

      expect(
        await prisma.changeproposalairecords.beginConfirm(
          draft._id,
          draft.requester,
          now,
        ),
      ).toBe(true);

      const read = await prisma.changeproposalairecords.findDraftForRequester(
        draft._id,
        draft.requester,
      );
      expect(read?.state).toBe('proposing');
      expect(read?.confirmLeaseUntil?.getTime()).toBe(
        now.getTime() + CONFIRM_LEASE_MS,
      );
      expect(read?.updatedAt.getTime()).toBeGreaterThan(
        draft.updatedAt.getTime(),
      );
    });

    it('refuses beginConfirm for another user, an expired held draft, and a proposing draft whose lease is still valid', async () => {
      const draft = await prisma.changeproposalairecords.createRecord(
        heldInput(),
      );
      const afterExpiry = new Date(
        draft.createdAt.getTime() + HELD_DRAFT_TTL_SECONDS * 1000 + 1,
      );

      expect(
        await prisma.changeproposalairecords.beginConfirm(
          draft._id,
          newObjectId(),
          new Date(),
        ),
      ).toBe(false);
      expect(
        await prisma.changeproposalairecords.beginConfirm(
          draft._id,
          draft.requester,
          afterExpiry,
        ),
      ).toBe(false);

      const now = new Date();
      expect(
        await prisma.changeproposalairecords.beginConfirm(
          draft._id,
          draft.requester,
          now,
        ),
      ).toBe(true);
      expect(
        await prisma.changeproposalairecords.beginConfirm(
          draft._id,
          draft.requester,
          new Date(now.getTime() + 1000),
        ),
      ).toBe(false);
      // a stalled confirm can be taken over once its lease has passed
      expect(
        await prisma.changeproposalairecords.beginConfirm(
          draft._id,
          draft.requester,
          new Date(now.getTime() + CONFIRM_LEASE_MS + 1),
        ),
      ).toBe(true);
    });

    it('returns a proposing draft to held without the lease', async () => {
      const draft = await prisma.changeproposalairecords.createRecord(
        heldInput(),
      );
      await prisma.changeproposalairecords.beginConfirm(
        draft._id,
        draft.requester,
        new Date(),
      );

      expect(await prisma.changeproposalairecords.returnToHeld(draft._id)).toBe(
        true,
      );
      expect(await prisma.changeproposalairecords.returnToHeld(draft._id)).toBe(
        false,
      );
      const raw = await rawRecord(draft._id);
      expect(raw?.state).toBe('held');
      expect(raw).not.toHaveProperty('confirmLeaseUntil');
    });

    it('completes a proposing draft into a proposed record that keeps no operations, expiry or lease', async () => {
      const draft = await prisma.changeproposalairecords.createRecord(
        heldInput(),
      );
      const proposalId = newObjectId();
      expect(
        await prisma.changeproposalairecords.completeConfirm(
          draft._id,
          proposalId,
          ['core-key'],
        ),
      ).toBe(false);
      await prisma.changeproposalairecords.beginConfirm(
        draft._id,
        draft.requester,
        new Date(),
      );

      expect(
        await prisma.changeproposalairecords.completeConfirm(
          draft._id,
          proposalId,
          ['core-key'],
        ),
      ).toBe(true);

      const raw = await rawRecord(draft._id);
      expect(raw?.state).toBe('proposed');
      expect(raw?.proposalId?.toString()).toBe(proposalId);
      expect(raw).not.toHaveProperty('expiresAt');
      expect(raw).not.toHaveProperty('confirmLeaseUntil');
      expect(raw?.operations).toStrictEqual([]);
      expect(raw?.aiSuggestedOperationKeys).toStrictEqual(['core-key']);
      expect(
        (await prisma.changeproposalairecords.findProposedRecord(proposalId))
          ?._id,
      ).toBe(draft._id);
    });

    it('cancels a held draft with a shorter expiry, once', async () => {
      const draft = await prisma.changeproposalairecords.createRecord(
        heldInput(),
      );
      const now = new Date();

      expect(
        await prisma.changeproposalairecords.cancelHeld(
          draft._id,
          newObjectId(),
          now,
        ),
      ).toBe(false);
      expect(
        await prisma.changeproposalairecords.cancelHeld(
          draft._id,
          draft.requester,
          now,
        ),
      ).toBe(true);
      expect(
        await prisma.changeproposalairecords.cancelHeld(
          draft._id,
          draft.requester,
          now,
        ),
      ).toBe(false);

      const read = await prisma.changeproposalairecords.findDraftForRequester(
        draft._id,
        draft.requester,
      );
      expect(read?.state).toBe('cancelled');
      expect(read?.expiresAt?.getTime()).toBe(
        now.getTime() + CANCELLED_TTL_SECONDS * 1000,
      );
    });

    it('saves new narrower reads only while the draft is held', async () => {
      const draft = await prisma.changeproposalairecords.createRecord(
        heldInput(),
      );
      const narrower = newObjectId();
      const operations = (draft.operations ?? []).map((op) => ({
        ...op,
        narrowerReadPageIds: [narrower],
      }));

      expect(
        await prisma.changeproposalairecords.saveNarrowerReads(
          draft._id,
          draft.requester,
          operations,
        ),
      ).toBe(true);
      const read = await prisma.changeproposalairecords.findDraftForRequester(
        draft._id,
        draft.requester,
      );
      expect(read?.operations).toStrictEqual(operations);

      await prisma.changeproposalairecords.cancelHeld(
        draft._id,
        draft.requester,
        new Date(),
      );
      expect(
        await prisma.changeproposalairecords.saveNarrowerReads(
          draft._id,
          draft.requester,
          operations,
        ),
      ).toBe(false);
    });

    it('marks every record of a thread as thread-deleted', async () => {
      const threadId = `thread-${newObjectId()}`;
      const held = await prisma.changeproposalairecords.createRecord(
        heldInput({ threadId }),
      );
      const proposed = await prisma.changeproposalairecords.createRecord(
        proposedInput({ threadId }),
      );
      const at = new Date();

      await prisma.changeproposalairecords.markThreadDeleted(threadId, at);

      expect((await rawRecord(held._id))?.threadDeletedAt).toEqual(at);
      expect(
        (
          await prisma.changeproposalairecords.findProposedRecord(
            proposed.proposalId ?? '',
          )
        )?.threadDeletedAt,
      ).toEqual(at);
    });
  });
});
