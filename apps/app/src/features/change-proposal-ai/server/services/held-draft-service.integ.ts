import type { IUserHasId } from '@growi/core';
import { getIdStringForRef, PageGrant } from '@growi/core';
import mongoose from 'mongoose';
import { mock } from 'vitest-mock-extended';

import { getInstance } from '^/test/setup/crowi';

import type {
  ApplyTrigger,
  AutoApplyPolicy,
  BasedOn,
} from '~/features/change-proposal/interfaces';
import {
  type ChangeProposalService,
  createChangeProposalService,
  type ServiceError,
} from '~/features/change-proposal/server';
import { createApplierTestKit } from '~/features/change-proposal/server/services/proposal-applier.test-kit';
import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import { beginActivity } from '~/server/service/activity/index';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

import type { ConfirmDraftRequest, HoldReason } from '../../interfaces';
import {
  CONFIRM_LEASE_MS,
  HELD_DRAFT_TTL_SECONDS,
} from '../models/change-proposal-ai-record';
import type {
  ChangeProposalAiRecordDocument,
  NewDraftOperation,
  ReadPage,
} from '../models/types';
import { getAiRecordForRequester } from './ai-record-service';
import {
  createHeldDraftService,
  type HeldDraftService,
} from './held-draft-service';

const TEST_IP = '10.0.0.182';
const TEST_ENDPOINT = '/_api/v3/change-proposal-ai/drafts/x/confirm';
const PREFIX = '/cp-ai-held-draft-integ';

const newObjectId = (): string => new mongoose.Types.ObjectId().toString();

describe('HeldDraftService', () => {
  let crowi: Crowi;
  let coreService: ChangeProposalService;
  let service: HeldDraftService;
  const kit = createApplierTestKit({
    getCrowi: () => crowi,
    prefix: PREFIX,
    ip: TEST_IP,
    usernames: {
      requester: 'cpAiHeldDraftRequester',
      subscriber: 'cpAiHeldDraftSubscriber',
      other: 'cpAiHeldDraftOther',
    },
  });
  const { users } = kit;
  const pageModel = () => mongoose.model<PageDocument, PageModel>('Page');

  // What the route's addActivity would hand over
  const requestTrigger = (): ApplyTrigger => {
    const { activityId } = beginActivity({
      ip: TEST_IP,
      endpoint: TEST_ENDPOINT,
      userId: users.requester._id.toString(),
      username: users.requester.username,
      createdAt: new Date(),
    });
    return { kind: 'request', activityId };
  };
  const metaFor = (trigger: ApplyTrigger = requestTrigger()) => ({
    ip: TEST_IP,
    endpoint: TEST_ENDPOINT,
    trigger,
  });

  const editOp = async (
    label: string,
    overrides: Partial<{
      isAiSuggestion: boolean;
      narrowerReadPageIds: readonly string[];
    }> = {},
  ): Promise<NewDraftOperation> => {
    const page = await kit.createPage(label);
    if (page.revision == null) {
      throw new Error(`${page.path} has no revision`);
    }
    return {
      type: 'edit',
      page: { id: page._id.toString(), path: page.path },
      baseRevisionId: getIdStringForRef(page.revision),
      normalizedBase: 'base body',
      body: `new body of ${label}`,
      isAiSuggestion: false,
      narrowerReadPageIds: [],
      ...overrides,
    };
  };

  const createOp = (
    path: string,
    overrides: Partial<{
      isAiSuggestion: boolean;
      narrowerReadPageIds: readonly string[];
    }> = {},
  ): NewDraftOperation => ({
    type: 'create',
    path,
    body: `body of ${path}`,
    isAiSuggestion: true,
    narrowerReadPageIds: [],
    ...overrides,
  });

  const holdDraft = (
    operations: readonly NewDraftOperation[],
    options: {
      readonly readPages?: readonly ReadPage[];
      readonly basedOn?: BasedOn;
      readonly createdAt?: Date;
      readonly holdReasons?: readonly HoldReason[];
    } = {},
  ): Promise<ChangeProposalAiRecordDocument> =>
    prisma.changeproposalairecords.createRecord(
      {
        state: 'held',
        requester: users.requester._id.toString(),
        threadId: newObjectId(),
        runId: `run-${newObjectId()}`,
        summary: 'held summary',
        modelLabel: 'test-model',
        readPages: options.readPages ?? [],
        holdReasons: options.holdReasons ?? ['ai-suggested-target'],
        operations,
        ...(options.basedOn == null ? {} : { basedOn: options.basedOn }),
      },
      options.createdAt,
    );

  const keysOf = (draft: ChangeProposalAiRecordDocument): string[] =>
    (draft.operations ?? []).map((op) => op.key);

  const select = (
    keys: readonly string[],
    overrides: Partial<ConfirmDraftRequest> = {},
  ): ConfirmDraftRequest => ({
    includeOperationKeys: keys,
    ...overrides,
  });

  const acknowledging = (
    pageIds: readonly string[],
  ): Pick<ConfirmDraftRequest, 'acknowledgedNarrowerReads'> => ({
    acknowledgedNarrowerReads: { pageIds },
  });

  const reloadDraft = (id: string) =>
    prisma.changeproposalairecords.findDraftForRequester(
      id,
      users.requester._id.toString(),
    );

  const countProposalsOfRequester = () =>
    prisma.changeproposals.count({
      where: { requester: users.requester._id.toString() },
    });

  const confirmedProposalId = (
    result: Awaited<ReturnType<HeldDraftService['confirmDraft']>>,
  ): string => {
    if (!result.ok) {
      throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
    }
    return result.value.proposalId;
  };

  const ownerOnlyPage = async (label: string, owner: IUserHasId) => {
    const path = kit.nextPath(label);
    const page = await pageModel().create({
      path,
      grant: PageGrant.GRANT_OWNER,
      grantedUsers: [owner._id],
    });
    return { id: page._id.toString(), path };
  };

  const setPolicy = (policy: AutoApplyPolicy) =>
    configManager.updateConfigs({ 'changeProposal:autoApplyPolicy': policy });

  beforeAll(async () => {
    crowi = await getInstance();
    await kit.setUp();
    coreService = createChangeProposalService(crowi, {
      applier: kit.newApplier(),
    });
    service = createHeldDraftService({ coreService });
  });

  beforeEach(() => {
    vi.spyOn(crowi.pageService.pageEvent, 'emit').mockReturnValue(true);
  });

  afterEach(async () => {
    await kit.waitForPageOperationsToFinish();
    vi.restoreAllMocks();
    await configManager.updateConfigs(
      { 'changeProposal:autoApplyPolicy': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    await prisma.changeproposalairecords.deleteMany({
      where: { requester: users.requester._id.toString() },
    });
    await prisma.changeproposals.deleteMany({
      where: { requester: users.requester._id.toString() },
    });
    await kit.tearDown();
  });

  describe('getDraft', () => {
    it('returns the held draft to its requester, naming narrower reads by their recorded path', async () => {
      const narrower = await ownerOnlyPage('secret', users.requester);
      const edit = await editOp('get-edit', {
        narrowerReadPageIds: [narrower.id],
      });
      const createPath = kit.nextPath('get-create');
      const draft = await holdDraft([edit, createOp(createPath)], {
        readPages: [{ pageId: narrower.id, path: '/recorded/secret' }],
      });
      const [editKey, createKey] = keysOf(draft);

      const result = await service.getDraft(draft._id, users.requester);

      if (!result.ok) {
        throw new Error(JSON.stringify(result.error));
      }
      expect(result.value).toEqual({
        id: draft._id,
        state: 'held',
        summary: 'held summary',
        reasons: ['ai-suggested-target'],
        operations: [
          {
            key: editKey,
            type: 'edit',
            isAiSuggestion: false,
            isPlacementSpecified: true,
            page: edit.type === 'edit' ? edit.page : undefined,
            baseRevisionId:
              edit.type === 'edit' ? edit.baseRevisionId : undefined,
            proposedBody: 'new body of get-edit',
          },
          {
            key: createKey,
            type: 'create',
            isAiSuggestion: true,
            isPlacementSpecified: false,
            path: createPath,
            proposedBody: `body of ${createPath}`,
          },
        ],
        narrowerReadPages: [{ pageId: narrower.id, path: '/recorded/secret' }],
        expiresAt: draft.expiresAt?.toISOString(),
      });
    });

    it('returns the same not-found to another user and for a missing draft', async () => {
      const draft = await holdDraft([await editOp('get-other')]);

      const other = await service.getDraft(draft._id, users.other);
      const missing = await service.getDraft(newObjectId(), users.requester);

      expect(other).toEqual({ ok: false, error: { code: 'not-found' } });
      expect(missing).toEqual(other);
    });
  });

  describe('confirmDraft', () => {
    it('creates the proposal from the selected operations only and records it as the AI record', async () => {
      const editA = await editOp('selected-a');
      const editB = await editOp('selected-b', { isAiSuggestion: true });
      const readPage = await kit.createPage('read');
      const draft = await holdDraft([editA, editB], {
        readPages: [{ pageId: readPage._id.toString(), path: readPage.path }],
      });
      const [keyA] = keysOf(draft);

      const proposalId = confirmedProposalId(
        await service.confirmDraft(
          draft._id,
          users.requester,
          select([keyA]),
          metaFor(),
        ),
      );

      const proposal = await kit.reload(proposalId);
      expect(proposal.entry).toBe('ai-chat');
      expect(proposal.modelLabel).toBe('test-model');
      expect(proposal.operations).toHaveLength(1);
      expect(proposal.operations[0]).toMatchObject({
        type: 'edit',
        pageId: editA.type === 'edit' ? editA.page.id : undefined,
        status: 'pending',
      });
      expect(proposal.perPageNotifications).toBe(true);

      const record = await reloadDraft(draft._id);
      expect(record).toMatchObject({
        state: 'proposed',
        proposalId,
        operations: [],
        aiSuggestedOperationKeys: [],
      });
      expect(record).not.toHaveProperty('expiresAt');
      expect(record).not.toHaveProperty('confirmLeaseUntil');

      const aiRecord = await getAiRecordForRequester(
        proposalId,
        users.requester,
      );
      expect(aiRecord).toMatchObject({
        ok: true,
        value: {
          proposalId,
          summary: 'held summary',
          readPages: [{ id: readPage._id.toString(), path: readPage.path }],
        },
      });
    });

    it('replaces the draft keys of selected AI suggestions with the keys of the created operations', async () => {
      const editA = await editOp('suggested-a');
      const editB = await editOp('suggested-b', { isAiSuggestion: true });
      const draft = await holdDraft([editA, editB]);

      const proposalId = confirmedProposalId(
        await service.confirmDraft(
          draft._id,
          users.requester,
          select(keysOf(draft)),
          metaFor(),
        ),
      );

      const proposal = await kit.reload(proposalId);
      const suggested = proposal.operations.find(
        (op) =>
          op.type === 'edit' &&
          editB.type === 'edit' &&
          op.pageId === editB.page.id,
      );
      const record = await reloadDraft(draft._id);
      expect(record?.aiSuggestedOperationKeys).toEqual([suggested?.key]);
    });

    it('creates a re-placed page under the chosen parent with the name the AI gave', async () => {
      const draft = await holdDraft([createOp(`${PREFIX}/ai-chosen/new-name`)]);
      const [key] = keysOf(draft);
      const parentPath = kit.nextPath('chosen-parent');

      const proposalId = confirmedProposalId(
        await service.confirmDraft(
          draft._id,
          users.requester,
          select([key], { placements: [{ operationKey: key, parentPath }] }),
          metaFor(),
        ),
      );

      const proposal = await kit.reload(proposalId);
      expect(proposal.operations[0]).toMatchObject({
        type: 'create',
        path: `${parentPath}/new-name`,
      });
    });

    it.each([
      { parentPath: '/', expected: '/new-name' },
      { parentPath: '/a/b/', expected: '/a/b/new-name' },
    ])('joins the parent $parentPath and the name into $expected', async ({
      parentPath,
      expected,
    }) => {
      const core = mock<ChangeProposalService>();
      core.createProposal.mockResolvedValue({
        ok: false,
        error: { code: 'feature-disabled' },
      });
      const draft = await holdDraft([createOp('/x/y/new-name')]);
      const [key] = keysOf(draft);

      await createHeldDraftService({ coreService: core }).confirmDraft(
        draft._id,
        users.requester,
        select([key], { placements: [{ operationKey: key, parentPath }] }),
        metaFor(),
      );

      expect(core.createProposal.mock.calls[0][0].operations).toEqual([
        { type: 'create', path: expected, body: 'body of /x/y/new-name' },
      ]);
    });

    it.each<{ name: string; request: (keys: string[]) => ConfirmDraftRequest }>(
      [
        { name: 'an empty selection', request: () => select([]) },
        {
          name: 'an unknown key',
          request: (keys) => select([keys[0], 'unknown-key']),
        },
        {
          name: 'a repeated key',
          request: (keys) => select([keys[0], keys[0]]),
        },
        {
          name: 'a placement on an edit',
          request: (keys) =>
            select(keys, {
              placements: [{ operationKey: keys[0], parentPath: '/p' }],
            }),
        },
        {
          name: 'a placement on an operation that is not selected',
          request: (keys) =>
            select([keys[0]], {
              placements: [{ operationKey: keys[1], parentPath: '/p' }],
            }),
        },
      ],
    )('refuses $name as invalid-selection without creating anything', async ({
      request,
    }) => {
      const core = mock<ChangeProposalService>();
      const draft = await holdDraft([
        await editOp('invalid-edit'),
        createOp(kit.nextPath('invalid-create')),
      ]);

      const result = await createHeldDraftService({
        coreService: core,
      }).confirmDraft(
        draft._id,
        users.requester,
        request(keysOf(draft)),
        metaFor(),
      );

      expect(result).toEqual({
        ok: false,
        error: { code: 'invalid-selection' },
      });
      expect(core.createProposal).not.toHaveBeenCalled();
      expect((await reloadDraft(draft._id))?.state).toBe('held');
    });

    describe('re-checking the audience', () => {
      it('saves and returns the new list when a read page became narrower since the draft was held', async () => {
        const read = await kit.createPage('became-narrower');
        const edit = await editOp('recheck-target');
        const draft = await holdDraft([edit], {
          readPages: [{ pageId: read._id.toString(), path: read.path }],
        });
        const [key] = keysOf(draft);
        await pageModel().updateOne(
          { _id: read._id },
          { grant: PageGrant.GRANT_OWNER, grantedUsers: [users.requester._id] },
        );
        const before = await countProposalsOfRequester();

        const result = await service.confirmDraft(
          draft._id,
          users.requester,
          select([key], acknowledging([])),
          metaFor(),
        );

        const needsReconfirmation = {
          ok: false,
          error: {
            code: 'needs-reconfirmation',
            narrowerReadPages: [
              { pageId: read._id.toString(), path: read.path },
            ],
          },
        };
        expect(result).toEqual(needsReconfirmation);
        expect(await countProposalsOfRequester()).toBe(before);
        const saved = await reloadDraft(draft._id);
        expect(saved?.state).toBe('held');
        expect(saved).not.toHaveProperty('confirmLeaseUntil');
        expect(saved?.operations?.[0].narrowerReadPageIds).toEqual([
          read._id.toString(),
        ]);

        // A second submit of the same request has not acknowledged the new list
        const resent = await service.confirmDraft(
          draft._id,
          users.requester,
          select([key], acknowledging([])),
          metaFor(),
        );
        expect(resent).toEqual(needsReconfirmation);
        expect(await countProposalsOfRequester()).toBe(before);
        expect((await reloadDraft(draft._id))?.state).toBe('held');

        const acknowledged = await service.confirmDraft(
          draft._id,
          users.requester,
          select([key], acknowledging([read._id.toString()])),
          metaFor(),
        );
        expect(acknowledged.ok).toBe(true);
        expect(await countProposalsOfRequester()).toBe(before + 1);
      });

      it('re-checks a create against the audience of the parent the requester chose', async () => {
        const narrower = await ownerOnlyPage('secret-read', users.requester);
        const privateParent = await ownerOnlyPage(
          'private-parent',
          users.requester,
        );
        const draft = await holdDraft(
          [createOp(`${privateParent.path}/new-name`)],
          {
            readPages: [narrower].map(({ id, path }) => ({ pageId: id, path })),
          },
        );
        const [key] = keysOf(draft);

        const result = await service.confirmDraft(
          draft._id,
          users.requester,
          select([key], {
            placements: [{ operationKey: key, parentPath: PREFIX }],
            ...acknowledging([]),
          }),
          metaFor(),
        );

        expect(result).toEqual({
          ok: false,
          error: {
            code: 'needs-reconfirmation',
            narrowerReadPages: [{ pageId: narrower.id, path: narrower.path }],
          },
        });
      });

      it('returns the shown list again when the request does not acknowledge all of it, leaving the draft held', async () => {
        const narrower = await ownerOnlyPage('ack-secret', users.requester);
        const draft = await holdDraft(
          [
            await editOp('ack-target', {
              narrowerReadPageIds: [narrower.id],
            }),
          ],
          { readPages: [{ pageId: narrower.id, path: narrower.path }] },
        );
        const before = await countProposalsOfRequester();

        const needsReconfirmation = {
          ok: false,
          error: {
            code: 'needs-reconfirmation',
            narrowerReadPages: [{ pageId: narrower.id, path: narrower.path }],
          },
        };
        for (const request of [
          select(keysOf(draft)),
          select(keysOf(draft), acknowledging([])),
        ]) {
          expect(
            // biome-ignore lint/performance/noAwaitInLoops: each request must see the draft back to held
            await service.confirmDraft(
              draft._id,
              users.requester,
              request,
              metaFor(),
            ),
          ).toEqual(needsReconfirmation);
        }
        expect(await countProposalsOfRequester()).toBe(before);
        const after = await reloadDraft(draft._id);
        expect(after?.state).toBe('held');
        expect(after).not.toHaveProperty('confirmLeaseUntil');

        const acknowledged = await service.confirmDraft(
          draft._id,
          users.requester,
          select(keysOf(draft), acknowledging([narrower.id])),
          metaFor(),
        );
        expect(acknowledged.ok).toBe(true);
      });
    });

    it('refuses without the acknowledgement a draft held because the read record is incomplete', async () => {
      const draft = await holdDraft([await editOp('incomplete-reads')], {
        holdReasons: ['read-record-incomplete'],
      });
      const before = await countProposalsOfRequester();

      const result = await service.confirmDraft(
        draft._id,
        users.requester,
        select(keysOf(draft)),
        metaFor(),
      );

      expect(result).toEqual({
        ok: false,
        error: { code: 'acknowledgement-required' },
      });
      expect(await countProposalsOfRequester()).toBe(before);
      const after = await reloadDraft(draft._id);
      expect(after?.state).toBe('held');
      expect(after).not.toHaveProperty('confirmLeaseUntil');

      const acknowledged = await service.confirmDraft(
        draft._id,
        users.requester,
        select(keysOf(draft), acknowledging([])),
        metaFor(),
      );
      expect(acknowledged.ok).toBe(true);
      expect(await countProposalsOfRequester()).toBe(before + 1);
    });

    it('creates exactly one proposal when the requester confirms twice at once', async () => {
      const draft = await holdDraft([await editOp('concurrent')]);
      const before = await countProposalsOfRequester();

      const results = await Promise.all(
        [0, 1].map(() =>
          service.confirmDraft(
            draft._id,
            users.requester,
            select(keysOf(draft)),
            metaFor(),
          ),
        ),
      );

      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok)).toEqual([
        { ok: false, error: { code: 'not-held' } },
      ]);
      expect(await countProposalsOfRequester()).toBe(before + 1);
    });

    it('confirms a draft stuck in proposing once its lease has passed, but not while the lease holds', async () => {
      const draft = await holdDraft([await editOp('stuck')]);
      const requesterId = users.requester._id.toString();
      await prisma.changeproposalairecords.beginConfirm(
        draft._id,
        requesterId,
        new Date(),
      );

      const whileLeased = await service.confirmDraft(
        draft._id,
        users.requester,
        select(keysOf(draft)),
        metaFor(),
      );
      expect(whileLeased).toEqual({ ok: false, error: { code: 'not-held' } });

      await prisma.changeproposalairecords.returnToHeld(draft._id);
      await prisma.changeproposalairecords.beginConfirm(
        draft._id,
        requesterId,
        new Date(Date.now() - CONFIRM_LEASE_MS - 1000),
      );
      expect((await reloadDraft(draft._id))?.state).toBe('proposing');

      const afterLease = await service.confirmDraft(
        draft._id,
        users.requester,
        select(keysOf(draft)),
        metaFor(),
      );
      expect(afterLease.ok).toBe(true);
      expect((await reloadDraft(draft._id))?.state).toBe('proposed');
    });

    it.each([
      { name: 'past its expiry', ageSeconds: HELD_DRAFT_TTL_SECONDS + 60 },
      {
        // the TTL index could remove it while core is creating the proposal
        name: 'within one lease of its expiry',
        ageSeconds: HELD_DRAFT_TTL_SECONDS - CONFIRM_LEASE_MS / 1000 / 2,
      },
    ])('refuses a held draft $name without waiting for the TTL index', async ({
      ageSeconds,
    }) => {
      const core = mock<ChangeProposalService>();
      const draft = await holdDraft([await editOp('expired')], {
        createdAt: new Date(Date.now() - ageSeconds * 1000),
      });

      const result = await createHeldDraftService({
        coreService: core,
      }).confirmDraft(
        draft._id,
        users.requester,
        select(keysOf(draft)),
        metaFor(),
      );

      expect(result).toEqual({ ok: false, error: { code: 'not-held' } });
      expect(core.createProposal).not.toHaveBeenCalled();
    });

    it('refuses a draft stuck in proposing whose held expiry has passed, even after its lease', async () => {
      const core = mock<ChangeProposalService>();
      const createdAt = new Date(
        Date.now() - (HELD_DRAFT_TTL_SECONDS + 60) * 1000,
      );
      const draft = await holdDraft([await editOp('stuck-expired')], {
        createdAt,
      });
      // Began just before the held expiry; both the expiry and the lease are past now
      await prisma.changeproposalairecords.beginConfirm(
        draft._id,
        users.requester._id.toString(),
        new Date(createdAt.getTime() + HELD_DRAFT_TTL_SECONDS * 1000 - 1000),
      );
      expect((await reloadDraft(draft._id))?.state).toBe('proposing');

      const result = await createHeldDraftService({
        coreService: core,
      }).confirmDraft(
        draft._id,
        users.requester,
        select(keysOf(draft)),
        metaFor(),
      );

      expect(result).toEqual({ ok: false, error: { code: 'not-held' } });
      expect(core.createProposal).not.toHaveBeenCalled();
    });

    it('returns not-found to another user', async () => {
      const draft = await holdDraft([await editOp('confirm-other')]);

      const result = await service.confirmDraft(
        draft._id,
        users.other,
        select(keysOf(draft)),
        metaFor(),
      );

      expect(result).toEqual({ ok: false, error: { code: 'not-found' } });
      expect((await reloadDraft(draft._id))?.state).toBe('held');
    });

    it('returns the draft to held with the key of the operation core refused, and can then confirm without it', async () => {
      const editA = await editOp('refused-a');
      const editB = await editOp('refused-b');
      const draft = await holdDraft([editA, editB]);
      const [keyA, keyB] = keysOf(draft);
      if (editB.type !== 'edit') throw new Error('edit expected');
      // Page B is hidden from the requester after the draft was held
      await pageModel().updateOne(
        { _id: editB.page.id },
        { grant: PageGrant.GRANT_OWNER, grantedUsers: [users.other._id] },
      );

      const refused = await service.confirmDraft(
        draft._id,
        users.requester,
        select([keyA, keyB]),
        metaFor(),
      );

      expect(refused).toEqual({
        ok: false,
        error: {
          code: 'core-rejected',
          error: { code: 'target-unavailable', index: 1 },
          operationKey: keyB,
        },
      });
      const after = await reloadDraft(draft._id);
      expect(after?.state).toBe('held');
      expect(after).not.toHaveProperty('confirmLeaseUntil');

      const withoutB = await service.confirmDraft(
        draft._id,
        users.requester,
        select([keyA]),
        metaFor(),
      );
      expect(withoutB.ok).toBe(true);
    });

    describe('mapping core errors', () => {
      // The selection [B, C] reaches core as [B, C]; core index 1 is key C
      it.each<{ error: ServiceError; keyAt?: number }>([
        {
          error: {
            code: 'input-rejected',
            rejection: { code: 'invalid-path', index: 1 },
          },
          keyAt: 1,
        },
        {
          error: {
            code: 'input-rejected',
            rejection: { code: 'too-many-operations', max: 1 },
          },
        },
        {
          error: {
            code: 'input-rejected',
            rejection: { code: 'invalid-reviewer', index: 0 },
          },
        },
        { error: { code: 'feature-disabled' } },
        { error: { code: 'daily-limit-reached', max: 3 } },
        { error: { code: 'target-unavailable', index: 0 }, keyAt: 0 },
        { error: { code: 'base-revision-mismatch', index: 1 }, keyAt: 1 },
        { error: { code: 'user-not-allowed' } },
        { error: { code: 'based-on-unavailable' } },
        {
          error: {
            code: 'based-on-operation-not-eligible',
            operationKey: 'original-key',
          },
        },
        { error: { code: 'not-found' } },
        { error: { code: 'not-open' } },
        { error: { code: 'reviewers-disabled' } },
        { error: { code: 'reviewer-not-found' } },
      ])('returns $error.code with the selected key at $keyAt and puts the draft back to held', async ({
        error,
        keyAt,
      }) => {
        const core = mock<ChangeProposalService>();
        core.createProposal.mockResolvedValue({ ok: false, error });
        const draft = await holdDraft([
          await editOp('map-a'),
          await editOp('map-b'),
          await editOp('map-c'),
        ]);
        const selected = keysOf(draft).slice(1);

        const result = await createHeldDraftService({
          coreService: core,
        }).confirmDraft(
          draft._id,
          users.requester,
          select(selected),
          metaFor(),
        );

        expect(result).toEqual({
          ok: false,
          error: {
            code: 'core-rejected',
            error,
            ...(keyAt == null ? {} : { operationKey: selected[keyAt] }),
          },
        });
        expect((await reloadDraft(draft._id))?.state).toBe('held');
      });
    });

    it('puts the draft back to held when core throws', async () => {
      const core = mock<ChangeProposalService>();
      core.createProposal.mockRejectedValue(new Error('boom'));
      const draft = await holdDraft([await editOp('throws')]);

      await expect(
        createHeldDraftService({ coreService: core }).confirmDraft(
          draft._id,
          users.requester,
          select(keysOf(draft)),
          metaFor(),
        ),
      ).rejects.toThrow('boom');
      expect((await reloadDraft(draft._id))?.state).toBe('held');
    });

    it('passes the route trigger and request as given, and no per-page notifications, reviewers or purpose', async () => {
      const core = mock<ChangeProposalService>();
      core.createProposal.mockResolvedValue({
        ok: false,
        error: { code: 'feature-disabled' },
      });
      const draft = await holdDraft([await editOp('passes')]);
      const trigger = requestTrigger();

      await createHeldDraftService({ coreService: core }).confirmDraft(
        draft._id,
        users.requester,
        select(keysOf(draft)),
        metaFor(trigger),
      );

      const [request] = core.createProposal.mock.calls[0];
      expect(request).toMatchObject({
        requester: users.requester,
        entry: 'ai-chat',
        modelLabel: 'test-model',
        request: { ip: TEST_IP, endpoint: TEST_ENDPOINT },
        trigger,
      });
      expect(request).not.toHaveProperty('perPageNotifications');
      expect(request).not.toHaveProperty('reviewers');
      expect(request).not.toHaveProperty('purpose');
      expect(request).not.toHaveProperty('basedOn');
    });

    it('passes the original of a rework draft to core, which leaves the operations pending even with auto-apply on', async () => {
      await setPolicy('all');
      const target = await editOp('rework-target');
      if (target.type !== 'edit') throw new Error('edit expected');
      const base = await coreService.createProposal({
        requester: users.requester,
        entry: 'ai-chat',
        operations: [
          {
            type: 'edit',
            pageId: target.page.id,
            baseRevisionId: target.baseRevisionId,
            body: 'applied body',
          },
        ],
      });
      await kit.waitForPageOperationsToFinish();
      if (!base.ok) throw new Error(JSON.stringify(base.error));
      const applied = await kit.reload(base.value.proposalId);
      expect(applied.operations[0].status).toBe('applied');
      const basedOn: BasedOn = {
        proposalId: applied._id,
        relation: 'rework',
        operationKeys: [applied.operations[0].key],
      };
      const page = await kit.findPage(target.page.id);
      if (page.revision == null) throw new Error('no revision');
      const draft = await holdDraft(
        [
          {
            ...target,
            baseRevisionId: getIdStringForRef(page.revision),
            normalizedBase: 'applied body',
            body: 'reworked body',
          },
        ],
        { basedOn },
      );

      const proposalId = confirmedProposalId(
        await service.confirmDraft(
          draft._id,
          users.requester,
          select(keysOf(draft)),
          metaFor(),
        ),
      );
      await kit.waitForPageOperationsToFinish();

      const proposal = await kit.reload(proposalId);
      expect(proposal.basedOn).toEqual(basedOn);
      expect(proposal.operations.map((op) => op.status)).toEqual(['pending']);
    });
  });

  describe('cancelDraft', () => {
    it('cancels the draft for good', async () => {
      const draft = await holdDraft([await editOp('cancel')]);

      expect(await service.cancelDraft(draft._id, users.requester)).toEqual({
        ok: true,
      });

      expect(
        await service.confirmDraft(
          draft._id,
          users.requester,
          select(keysOf(draft)),
          metaFor(),
        ),
      ).toEqual({ ok: false, error: { code: 'not-held' } });
      expect(await service.cancelDraft(draft._id, users.requester)).toEqual({
        ok: false,
        error: { code: 'not-held' },
      });
      expect((await reloadDraft(draft._id))?.state).toBe('cancelled');
    });

    it('returns not-found to another user and for a missing draft', async () => {
      const draft = await holdDraft([await editOp('cancel-other')]);

      expect(await service.cancelDraft(draft._id, users.other)).toEqual({
        ok: false,
        error: { code: 'not-found' },
      });
      expect(await service.cancelDraft(newObjectId(), users.requester)).toEqual(
        { ok: false, error: { code: 'not-found' } },
      );
      expect((await reloadDraft(draft._id))?.state).toBe('held');
    });

    it('refuses to cancel an expired draft', async () => {
      const draft = await holdDraft([await editOp('cancel-expired')], {
        createdAt: new Date(Date.now() - (HELD_DRAFT_TTL_SECONDS + 60) * 1000),
      });

      expect(await service.cancelDraft(draft._id, users.requester)).toEqual({
        ok: false,
        error: { code: 'not-held' },
      });
    });
  });
});
