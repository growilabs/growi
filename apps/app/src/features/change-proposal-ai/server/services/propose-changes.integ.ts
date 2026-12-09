import { PageGrant } from '@growi/core';
import mongoose from 'mongoose';
import { mock } from 'vitest-mock-extended';

import { getInstance } from '^/test/setup/crowi';

import type {
  BasedOn,
  CreatableOperationType,
} from '~/features/change-proposal/interfaces';
import {
  type ChangeProposalService,
  createChangeProposalService,
  type ServiceError,
} from '~/features/change-proposal/server';
import { createApplierTestKit } from '~/features/change-proposal/server/services/proposal-applier.test-kit';
import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

import type { ProposeChangesToolOutput } from '../../interfaces';
import type { RawOperation } from '../domain';
import {
  MAX_PROPOSALS_PER_RUN,
  type ProposeChangesContext,
  proposeChanges,
} from './propose-changes';
import { type ReadEntry, recordReads, startLedger } from './read-ledger';

const TEST_IP = '10.0.0.181';
const PREFIX = '/cp-ai-propose-changes-integ';

const ALL_TYPES: ReadonlySet<CreatableOperationType> = new Set([
  'edit',
  'create',
  'move',
]);

const newObjectId = (): string => new mongoose.Types.ObjectId().toString();

describe('proposeChanges', () => {
  let crowi: Crowi;
  let coreService: ChangeProposalService;
  const kit = createApplierTestKit({
    getCrowi: () => crowi,
    prefix: PREFIX,
    ip: TEST_IP,
    usernames: {
      requester: 'cpAiProposeChangesRequester',
      subscriber: 'cpAiProposeChangesSubscriber',
      other: 'cpAiProposeChangesOther',
    },
  });
  const { users } = kit;
  const threadIds: string[] = [];

  const editOf = (pageId: string, from = 'base', to = 'new'): RawOperation => ({
    type: 'edit',
    target: { pageId },
    edits: [{ oldString: from, newString: to }],
  });

  // A thread whose reads were all recorded, holding the given reads
  const startThread = async (
    reads: readonly ReadEntry[] = [],
  ): Promise<string> => {
    const threadId = newObjectId();
    threadIds.push(threadId);
    const at = new Date();
    await startLedger({
      threadId,
      requesterId: users.requester._id.toString(),
      threadCreatedAt: at,
      runStartedAt: at,
    });
    if (reads.length > 0) {
      await recordReads(threadId, reads);
    }
    return threadId;
  };

  const contextFor = (
    threadId: string,
    overrides: Partial<ProposeChangesContext> = {},
  ): ProposeChangesContext => ({
    requester: users.requester,
    threadId,
    runId: `run-${newObjectId()}`,
    userText: [],
    enabledOperationTypes: ALL_TYPES,
    isReadRecordCompleteInRun: true,
    modelLabel: 'test-model',
    request: { ip: TEST_IP },
    coreService,
    ...overrides,
  });

  // The user text names each page between spaces, so every target counts as specified.
  const mentioning = (...paths: readonly string[]): readonly string[] => [
    `please edit ${paths.join(' ')} now`,
  ];

  const countProposalsOfRequester = () =>
    prisma.changeproposals.count({
      where: { requester: users.requester._id.toString() },
    });

  const expectRejected = (
    output: ProposeChangesToolOutput,
  ): Extract<ProposeChangesToolOutput, { result: 'rejected' }> => {
    if (output.result !== 'rejected') {
      throw new Error(`expected rejected, got ${output.result}`);
    }
    return output;
  };

  beforeAll(async () => {
    crowi = await getInstance();
    await kit.setUp();
    coreService = createChangeProposalService(crowi, {
      applier: kit.newApplier(),
    });
  });

  beforeEach(() => {
    vi.spyOn(crowi.pageService.pageEvent, 'emit').mockReturnValue(true);
  });

  afterEach(async () => {
    await kit.waitForPageOperationsToFinish();
    vi.restoreAllMocks();
    await configManager.updateConfigs(
      { 'changeProposal:maxOperationsPerProposal': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    await prisma.changeproposalairecords.deleteMany({
      where: { requester: users.requester._id.toString() },
    });
    await prisma.aichatreadledgers.deleteMany({
      where: { threadId: { in: threadIds } },
    });
    await prisma.changeproposals.deleteMany({
      where: { requester: users.requester._id.toString() },
    });
    await kit.tearDown();
  });

  describe('creating a Change Proposal', () => {
    it('creates one through core for an edit of a page the user named, and returns core keys and statuses', async () => {
      const page = await kit.createPage('specified');
      const threadId = await startThread([
        { pageId: page._id.toString(), path: page.path, via: 'content' },
      ]);
      const ctx = contextFor(threadId, { userText: mentioning(page.path) });

      const output = await proposeChanges(
        { operations: [editOf(page._id.toString())], summary: 'fix wording' },
        ctx,
      );

      if (output.result !== 'proposed') {
        throw new Error(`expected proposed, got ${JSON.stringify(output)}`);
      }
      const proposal = await prisma.changeproposals.findProposal(
        output.proposalId,
      );
      expect(proposal?.entry).toBe('ai-chat');
      expect(proposal?.modelLabel).toBe('test-model');
      expect(proposal?.requester).toBe(users.requester._id.toString());
      expect(proposal?.perPageNotifications).toBe(true);
      expect(proposal?.basedOn).toBeUndefined();
      expect(output.operations).toEqual([
        {
          key: proposal?.operations[0].key,
          type: 'edit',
          path: page.path,
          status: 'pending',
        },
      ]);

      const record = await prisma.changeproposalairecords.findProposedRecord(
        output.proposalId,
      );
      expect(record).toMatchObject({
        requester: users.requester._id.toString(),
        threadId,
        runId: ctx.runId,
        state: 'proposed',
        summary: 'fix wording',
        modelLabel: 'test-model',
        readPages: [{ pageId: page._id.toString(), path: page.path }],
        aiSuggestedOperationKeys: [],
      });
    });

    it('returns core-input-rejected (too-many-operations) and saves nothing when the admin limit is below the tool limit', async () => {
      await configManager.updateConfigs({
        'changeProposal:maxOperationsPerProposal': 1,
      });
      const pageA = await kit.createPage('limit-a');
      const pageB = await kit.createPage('limit-b');
      const threadId = await startThread();
      const ctx = contextFor(threadId, {
        userText: mentioning(pageA.path, pageB.path),
      });
      const before = await countProposalsOfRequester();

      const output = await proposeChanges(
        {
          operations: [
            editOf(pageA._id.toString()),
            editOf(pageB._id.toString()),
          ],
          summary: 's',
        },
        ctx,
      );

      expect(output).toEqual({
        result: 'rejected',
        code: 'core-input-rejected',
        detail: 'too-many-operations',
      });
      expect(await countProposalsOfRequester()).toBe(before);
      expect(await prisma.changeproposalairecords.countByRun(ctx.runId)).toBe(
        0,
      );
    });

    it('returns proposed with no operations and still saves the record when reading the proposal back fails', async () => {
      const page = await kit.createPage('read-back-fails');
      const threadId = await startThread();
      const core = mock<ChangeProposalService>();
      const proposalId = newObjectId();
      core.createProposal.mockResolvedValue({
        ok: true,
        value: { proposalId, apply: null },
      });
      core.getForViewer.mockResolvedValue({
        ok: false,
        error: { code: 'not-found' },
      });

      const output = await proposeChanges(
        { operations: [editOf(page._id.toString())], summary: 's' },
        contextFor(threadId, {
          userText: mentioning(page.path),
          coreService: core,
        }),
      );

      expect(output).toEqual({
        result: 'proposed',
        proposalId,
        operations: [],
      });
      expect(
        await prisma.changeproposalairecords.findProposedRecord(proposalId),
      ).toMatchObject({ state: 'proposed', threadId });
    });

    it('does not pass trigger, per-page notifications, reviewers or purpose to core', async () => {
      const page = await kit.createPage('no-extra-fields');
      const threadId = await startThread();
      const core = mock<ChangeProposalService>();
      core.createProposal.mockResolvedValue({
        ok: false,
        error: { code: 'feature-disabled' },
      });

      await proposeChanges(
        { operations: [editOf(page._id.toString())], summary: 's' },
        contextFor(threadId, {
          userText: mentioning(page.path),
          coreService: core,
        }),
      );

      const [request] = core.createProposal.mock.calls[0];
      expect(request).not.toHaveProperty('trigger');
      expect(request).not.toHaveProperty('perPageNotifications');
      expect(request).not.toHaveProperty('reviewers');
      expect(request).not.toHaveProperty('purpose');
      expect(request).not.toHaveProperty('basedOn');
      expect(request).toMatchObject({
        requester: users.requester,
        entry: 'ai-chat',
        request: { ip: TEST_IP },
      });
    });
  });

  describe('holding the proposal instead of creating it', () => {
    it('holds an edit of a page the user did not name, without calling core', async () => {
      const page = await kit.createPage('ai-suggested');
      const threadId = await startThread();
      const core = mock<ChangeProposalService>();
      const ctx = contextFor(threadId, {
        userText: ['please tidy things up'],
        coreService: core,
      });

      const output = await proposeChanges(
        { operations: [editOf(page._id.toString())], summary: 'tidy' },
        ctx,
      );

      if (output.result !== 'held') {
        throw new Error(`expected held, got ${JSON.stringify(output)}`);
      }
      expect(output.reasons).toEqual(['ai-suggested-target']);
      expect(output.operations).toEqual([
        { type: 'edit', path: page.path, isAiSuggestion: true },
      ]);
      expect(core.createProposal).not.toHaveBeenCalled();

      const record = await prisma.changeproposalairecords.findDraftForRequester(
        output.draftId,
        users.requester._id.toString(),
      );
      expect(record).toMatchObject({
        state: 'held',
        runId: ctx.runId,
        summary: 'tidy',
        holdReasons: ['ai-suggested-target'],
      });
      expect(record?.operations).toHaveLength(1);
      expect(record?.aiSuggestedOperationKeys).toEqual([
        record?.operations?.[0].key,
      ]);
    });

    it('holds when a read page is narrower, keeping its name and id out of the output', async () => {
      const Page = mongoose.model<PageDocument, PageModel>('Page');
      const narrowerPath = `${PREFIX}/owner-only-secret`;
      const narrower = await Page.create({
        path: narrowerPath,
        grant: PageGrant.GRANT_OWNER,
        grantedUsers: [users.requester._id],
      });
      const narrowerId = narrower._id.toString();
      const page = await kit.createPage('public-target');
      const threadId = await startThread([
        { pageId: narrowerId, path: narrowerPath, via: 'content' },
      ]);
      const core = mock<ChangeProposalService>();

      const output = await proposeChanges(
        { operations: [editOf(page._id.toString())], summary: 's' },
        contextFor(threadId, {
          userText: mentioning(page.path),
          coreService: core,
        }),
      );

      if (output.result !== 'held') {
        throw new Error(`expected held, got ${JSON.stringify(output)}`);
      }
      expect(output.reasons).toEqual(['narrower-read']);
      expect(output.operations).toEqual([
        { type: 'edit', path: page.path, isAiSuggestion: false },
      ]);
      const serialized = JSON.stringify(output);
      expect(serialized).not.toContain(narrowerId);
      expect(serialized).not.toContain('owner-only-secret');
      expect(core.createProposal).not.toHaveBeenCalled();

      const record = await prisma.changeproposalairecords.findDraftForRequester(
        output.draftId,
        users.requester._id.toString(),
      );
      expect(record?.operations?.[0].narrowerReadPageIds).toEqual([narrowerId]);
    });

    it.each([
      {
        name: 'the thread has no read ledger',
        hasLedger: false,
        isReadRecordCompleteInRun: true,
      },
      {
        name: 'recording failed during this run',
        hasLedger: true,
        isReadRecordCompleteInRun: false,
      },
    ])('holds as read-record-incomplete when $name', async ({
      hasLedger,
      isReadRecordCompleteInRun,
    }) => {
      const page = await kit.createPage('incomplete');
      const threadId = hasLedger ? await startThread() : newObjectId();
      const core = mock<ChangeProposalService>();

      const output = await proposeChanges(
        { operations: [editOf(page._id.toString())], summary: 's' },
        contextFor(threadId, {
          userText: mentioning(page.path),
          isReadRecordCompleteInRun,
          coreService: core,
        }),
      );

      expect(output).toMatchObject({
        result: 'held',
        reasons: ['read-record-incomplete'],
      });
      expect(core.createProposal).not.toHaveBeenCalled();
    });
    it('holds as read-record-incomplete on a later run after an earlier run failed to record its reads', async () => {
      const page = await kit.createPage('incomplete-earlier-run');
      const threadId = await startThread();
      // The earlier run's append is refused by the store (a page id that is not an ObjectId)
      expect(
        await recordReads(threadId, [
          { pageId: 'not-an-object-id', path: '/x', via: 'content' },
        ]),
      ).toStrictEqual({ ok: false });
      const core = mock<ChangeProposalService>();

      const output = await proposeChanges(
        { operations: [editOf(page._id.toString())], summary: 's' },
        contextFor(threadId, {
          userText: mentioning(page.path),
          isReadRecordCompleteInRun: true,
          coreService: core,
        }),
      );

      expect(output).toMatchObject({
        result: 'held',
        reasons: ['read-record-incomplete'],
      });
      expect(core.createProposal).not.toHaveBeenCalled();
    });
  });

  describe('follow-up and rework runs', () => {
    // A settled base whose move failed, so its key is eligible for a follow-up
    const storeFailedBase = async (): Promise<BasedOn> => {
      const base = await kit.storeProposal([
        {
          type: 'move',
          pageId: newObjectId(),
          fromPath: kit.nextPath('gone'),
          toPath: kit.nextPath('gone-dst'),
        },
      ]);
      await kit.newApplier().apply(base._id, { kind: 'background' });
      const settled = await kit.reload(base._id);
      return {
        proposalId: settled._id,
        relation: 'follow-up',
        operationKeys: [settled.operations[0].key],
      };
    };

    it('attaches the original to a proposal created right away', async () => {
      const basedOn = await storeFailedBase();
      const page = await kit.createPage('follow-up-created');
      const threadId = await startThread();

      const output = await proposeChanges(
        { operations: [editOf(page._id.toString())], summary: 's' },
        contextFor(threadId, { userText: mentioning(page.path), basedOn }),
      );

      if (output.result !== 'proposed') {
        throw new Error(`expected proposed, got ${JSON.stringify(output)}`);
      }
      const proposal = await prisma.changeproposals.findProposal(
        output.proposalId,
      );
      expect(proposal?.basedOn).toEqual(basedOn);
      const record = await prisma.changeproposalairecords.findProposedRecord(
        output.proposalId,
      );
      expect(record?.basedOn).toEqual(basedOn);
    });

    it('attaches the original to a held record', async () => {
      const basedOn = await storeFailedBase();
      const page = await kit.createPage('follow-up-held');
      const threadId = await startThread();

      const output = await proposeChanges(
        { operations: [editOf(page._id.toString())], summary: 's' },
        contextFor(threadId, { userText: ['do it'], basedOn }),
      );

      if (output.result !== 'held') {
        throw new Error(`expected held, got ${JSON.stringify(output)}`);
      }
      const record = await prisma.changeproposalairecords.findDraftForRequester(
        output.draftId,
        users.requester._id.toString(),
      );
      expect(record?.basedOn).toEqual(basedOn);
    });

    it('returns based-on-unavailable and saves nothing when core rejects the original', async () => {
      const page = await kit.createPage('follow-up-rejected');
      const threadId = await startThread();
      const ctx = contextFor(threadId, {
        userText: mentioning(page.path),
        basedOn: {
          proposalId: newObjectId(),
          relation: 'follow-up',
          operationKeys: ['missing-key'],
        },
      });
      const before = await countProposalsOfRequester();

      const output = await proposeChanges(
        { operations: [editOf(page._id.toString())], summary: 's' },
        ctx,
      );

      expect(output).toEqual({
        result: 'rejected',
        code: 'based-on-unavailable',
      });
      expect(await countProposalsOfRequester()).toBe(before);
      expect(await prisma.changeproposalairecords.countByRun(ctx.runId)).toBe(
        0,
      );
    });
  });

  describe('rejections', () => {
    it(`rejects once the run already has ${MAX_PROPOSALS_PER_RUN} proposals or held drafts`, async () => {
      const page = await kit.createPage('per-run-limit');
      const threadId = await startThread();
      const ctx = contextFor(threadId, { userText: ['no names here'] });
      const input = {
        operations: [editOf(page._id.toString())],
        summary: 's',
      };
      for (let i = 0; i < MAX_PROPOSALS_PER_RUN; i++) {
        // biome-ignore lint/performance/noAwaitInLoops: each call must see the previous record
        const held = await proposeChanges(input, ctx);
        expect(held.result).toBe('held');
      }

      const output = await proposeChanges(input, ctx);

      expect(output).toEqual({
        result: 'rejected',
        code: 'too-many-proposals-in-run',
      });
      expect(await prisma.changeproposalairecords.countByRun(ctx.runId)).toBe(
        MAX_PROPOSALS_PER_RUN,
      );
    });

    it('keeps the per-run limit when the calls of one run arrive at once', async () => {
      const page = await kit.createPage('per-run-limit-parallel');
      const threadId = await startThread();
      const ctx = contextFor(threadId, { userText: ['no names here'] });
      const input = {
        operations: [editOf(page._id.toString())],
        summary: 's',
      };

      const outputs = await Promise.all(
        Array.from({ length: MAX_PROPOSALS_PER_RUN + 1 }, () =>
          proposeChanges(input, ctx),
        ),
      );

      expect(
        outputs.filter(
          (output) =>
            output.result === 'rejected' &&
            output.code === 'too-many-proposals-in-run',
        ),
      ).toHaveLength(1);
      expect(await prisma.changeproposalairecords.countByRun(ctx.runId)).toBe(
        MAX_PROPOSALS_PER_RUN,
      );
    });

    it('returns the same target-unavailable for a missing page and an unviewable page, saving nothing', async () => {
      const Page = mongoose.model<PageDocument, PageModel>('Page');
      const hidden = await Page.create({
        path: `${PREFIX}/others-only`,
        grant: PageGrant.GRANT_OWNER,
        grantedUsers: [users.other._id],
      });
      const threadId = await startThread();
      const ctx = contextFor(threadId);

      const missing = await proposeChanges(
        { operations: [editOf(newObjectId())], summary: 's' },
        ctx,
      );
      const unviewable = await proposeChanges(
        { operations: [editOf(hidden._id.toString())], summary: 's' },
        ctx,
      );

      expect(missing).toEqual({
        result: 'rejected',
        code: 'target-unavailable',
        operationIndex: 0,
      });
      expect(unviewable).toEqual(missing);
      expect(await prisma.changeproposalairecords.countByRun(ctx.runId)).toBe(
        0,
      );
    });

    describe('mapping every core ServiceError', () => {
      // AI list [A, A, B] reaches core as [A, B]; core index 1 is AI index 2
      const callWithCoreError = async (error: ServiceError) => {
        const pageA = await kit.createPage('map-a');
        const pageB = await kit.createPage('map-b');
        const threadId = await startThread();
        const core = mock<ChangeProposalService>();
        core.createProposal.mockResolvedValue({ ok: false, error });
        const ctx = contextFor(threadId, {
          userText: mentioning(pageA.path, pageB.path),
          coreService: core,
        });
        const output = await proposeChanges(
          {
            operations: [
              editOf(pageA._id.toString(), 'base', 'first'),
              editOf(pageA._id.toString(), 'body', 'second'),
              editOf(pageB._id.toString()),
            ],
            summary: 's',
          },
          ctx,
        );
        expect(core.createProposal).toHaveBeenCalledTimes(1);
        expect(core.createProposal.mock.calls[0][0].operations).toHaveLength(2);
        expect(await prisma.changeproposalairecords.countByRun(ctx.runId)).toBe(
          0,
        );
        return expectRejected(output);
      };

      it.each<{
        readonly error: ServiceError;
        readonly expected: Omit<
          Extract<ProposeChangesToolOutput, { result: 'rejected' }>,
          'result'
        >;
      }>([
        {
          error: {
            code: 'input-rejected',
            rejection: { code: 'too-many-operations', max: 1 },
          },
          expected: {
            code: 'core-input-rejected',
            detail: 'too-many-operations',
          },
        },
        {
          error: {
            code: 'input-rejected',
            rejection: { code: 'invalid-path', index: 1 },
          },
          expected: {
            code: 'core-input-rejected',
            operationIndex: 2,
            detail: 'invalid-path',
          },
        },
        {
          error: { code: 'feature-disabled' },
          expected: { code: 'feature-disabled' },
        },
        {
          error: { code: 'daily-limit-reached', max: 7 },
          expected: { code: 'daily-limit-reached', detail: '7' },
        },
        {
          error: { code: 'target-unavailable', index: 1 },
          expected: { code: 'target-unavailable', operationIndex: 2 },
        },
        {
          error: { code: 'base-revision-mismatch', index: 1 },
          expected: { code: 'base-revision-changed', operationIndex: 2 },
        },
        {
          error: { code: 'target-unavailable', index: 0 },
          expected: { code: 'target-unavailable', operationIndex: 0 },
        },
        {
          error: { code: 'user-not-allowed' },
          expected: { code: 'user-not-allowed' },
        },
        {
          error: { code: 'based-on-unavailable' },
          expected: { code: 'based-on-unavailable' },
        },
        {
          error: {
            code: 'based-on-operation-not-eligible',
            operationKey: 'original-key',
          },
          expected: { code: 'based-on-operation-not-eligible' },
        },
        {
          error: { code: 'not-found' },
          expected: { code: 'core-unexpected-error' },
        },
        {
          error: { code: 'not-open' },
          expected: { code: 'core-unexpected-error' },
        },
        {
          error: { code: 'reviewers-disabled' },
          expected: { code: 'core-unexpected-error' },
        },
        {
          error: { code: 'reviewer-not-found' },
          expected: { code: 'core-unexpected-error' },
        },
      ])('maps $error.code to $expected.code', async ({ error, expected }) => {
        const output = await callWithCoreError(error);

        expect(output).toEqual({ result: 'rejected', ...expected });
      });
    });
  });
});
