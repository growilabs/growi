import type { IUserHasId } from '@growi/core';
import { getIdStringForRef, PageGrant } from '@growi/core';
import { SCOPE } from '@growi/core/dist/interfaces';
import express from 'express';
import mongoose, { type HydratedDocument } from 'mongoose';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import { getInstance } from '^/test/setup/crowi';

import {
  type ChangeProposalService,
  createChangeProposalService,
  type ServiceError,
} from '~/features/change-proposal/server';
import { createApplierTestKit } from '~/features/change-proposal/server/services/proposal-applier.test-kit';
import { ActionGroupSize, SupportedAction } from '~/interfaces/activity';
import type Crowi from '~/server/crowi';
import { AccessToken } from '~/server/models/access-token';
import type { PageDocument, PageModel } from '~/server/models/page';
import { UserStatus } from '~/server/models/user/conts';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

import type { HoldReason } from '../../interfaces';
import { MAX_LEDGER_ENTRIES } from '../models/chat-read-ledger';
import type {
  ChangeProposalAiRecordDocument,
  NewDraftOperation,
  ReadPage,
} from '../models/types';
import { createChangeProposalAiRouter } from '.';

const TEST_IP = '10.0.0.191';
const PREFIX = '/cp-ai-routes-integ';
const MOUNT_PATH = '/_api/v3/change-proposal-ai';
// Long enough for the fire-and-forget activity writes to land if they were going to.
const ABSENCE_WAIT_MS = 500;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const newObjectId = (): string => new mongoose.Types.ObjectId().toString();

describe('change-proposal-ai routes', () => {
  let crowi: Crowi;
  let app: express.Application;
  // Same routes, with a core service whose createProposal answers what a test sets
  let appWithMockCore: express.Application;
  const mockCore = mock<ChangeProposalService>();
  let currentUser: IUserHasId | undefined;
  const kit = createApplierTestKit({
    getCrowi: () => crowi,
    prefix: PREFIX,
    ip: TEST_IP,
    usernames: {
      requester: 'cpAiRoutesRequester',
      subscriber: 'cpAiRoutesSubscriber',
      other: 'cpAiRoutesOther',
    },
  });
  const { users } = kit;
  const READ_ONLY_USERNAME = 'cpAiRoutesReadOnly';
  let readOnlyUser: HydratedDocument<IUserHasId>;
  let pageWriteToken: string;
  let pageReadToken: string;
  const pageModel = () => mongoose.model<PageDocument, PageModel>('Page');

  const asUser = (user: IUserHasId | undefined) => {
    currentUser = user;
  };

  const draftUrl = (id: string, action?: 'confirm' | 'cancel') =>
    action == null
      ? `${MOUNT_PATH}/drafts/${id}`
      : `${MOUNT_PATH}/drafts/${id}/${action}`;
  const recordUrl = (proposalId: string) =>
    `${MOUNT_PATH}/records/${proposalId}`;

  const get = (url: string, target = app) =>
    request(target).get(url).set('X-Forwarded-For', TEST_IP);
  const post = (url: string, body: object = {}, target = app) =>
    request(target).post(url).set('X-Forwarded-For', TEST_IP).send(body);

  const activitiesAt = (endpoint: string) =>
    prisma.activities.findMany({ where: { ip: TEST_IP, endpoint } });

  const waitForActivitiesAt = (endpoint: string, count: number) =>
    vi.waitFor(
      async () => {
        const rows = await activitiesAt(endpoint);
        if (rows.length < count) {
          throw new Error(`${rows.length} activities at ${endpoint}`);
        }
        return rows;
      },
      { timeout: 5000, interval: 50 },
    );

  const expectNoActivityAt = async (endpoint: string) => {
    await sleep(ABSENCE_WAIT_MS);
    expect(await activitiesAt(endpoint)).toEqual([]);
  };

  const expectOneUnsettledAttempt = async (endpoint: string) => {
    const rows = await waitForActivitiesAt(endpoint, 1);
    await sleep(ABSENCE_WAIT_MS);
    expect(await activitiesAt(endpoint)).toHaveLength(1);
    expect(rows[0].action).toBe(SupportedAction.ACTION_UNSETTLED);
  };

  const editOp = async (label: string): Promise<NewDraftOperation> => {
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
      isAiSuggestion: true,
      narrowerReadPageIds: [],
    };
  };

  const holdDraft = (
    operations: readonly NewDraftOperation[],
    options: {
      readonly requester?: IUserHasId;
      readonly readPages?: readonly ReadPage[];
      readonly holdReasons?: readonly HoldReason[];
    } = {},
  ): Promise<ChangeProposalAiRecordDocument> =>
    prisma.changeproposalairecords.createRecord({
      state: 'held',
      requester: (options.requester ?? users.requester)._id.toString(),
      threadId: newObjectId(),
      runId: `run-${newObjectId()}`,
      summary: 'held summary',
      modelLabel: 'test-model',
      readPages: options.readPages ?? [],
      holdReasons: options.holdReasons ?? ['ai-suggested-target'],
      operations,
    });

  const heldEditDraft = async (label: string) => {
    const draft = await holdDraft([await editOp(label)]);
    const [key] = (draft.operations ?? []).map((op) => op.key);
    return { draft, key };
  };

  const confirmBody = (
    keys: readonly string[],
    acknowledgedPageIds?: readonly string[],
  ) => ({
    includeOperationKeys: keys,
    ...(acknowledgedPageIds == null
      ? {}
      : { acknowledgedNarrowerReads: { pageIds: acknowledgedPageIds } }),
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

  const buildApp = (router: express.Router): express.Application => {
    const responseHelpers: { response: Record<string, unknown> } = {
      response: {},
    };
    addCustomFunctionToResponse(responseHelpers);
    const built = express();
    // Activity rows carry req.ip; the suite's rows are found and removed by TEST_IP.
    built.set('trust proxy', true);
    built.use(express.json());
    built.use((req: express.Request & { user?: IUserHasId }, res, next) => {
      Object.assign(res, responseHelpers.response);
      if (currentUser != null) {
        req.user = currentUser;
      }
      next();
    });
    built.use(MOUNT_PATH, router);
    return built;
  };

  beforeAll(async () => {
    crowi = await getInstance();
    await kit.setUp();
    // CHANGE_PROPOSAL_CREATE is recorded only from the medium action group
    await configManager.updateConfigs({
      'app:auditLogEnabled': true,
      'app:auditLogActionGroupSize': ActionGroupSize.Medium,
    });

    readOnlyUser = await mongoose.model<IUserHasId>('User').create({
      name: READ_ONLY_USERNAME,
      username: READ_ONLY_USERNAME,
      email: `${READ_ONLY_USERNAME}@example.com`,
      status: UserStatus.STATUS_ACTIVE,
      readOnly: true,
    });
    const oneDayLater = new Date(Date.now() + 1000 * 60 * 60 * 24);
    pageWriteToken = (
      await AccessToken.generateToken(users.requester._id, oneDayLater, [
        SCOPE.WRITE.FEATURES.PAGE,
      ])
    ).token;
    pageReadToken = (
      await AccessToken.generateToken(users.requester._id, oneDayLater, [
        SCOPE.READ.FEATURES.PAGE,
      ])
    ).token;

    app = buildApp(
      createChangeProposalAiRouter(crowi, {
        coreService: createChangeProposalService(crowi, {
          applier: kit.newApplier(),
        }),
      }),
    );
    appWithMockCore = buildApp(
      createChangeProposalAiRouter(crowi, { coreService: mockCore }),
    );
  }, 120_000);

  beforeEach(() => {
    currentUser = undefined;
    vi.spyOn(crowi.pageService.pageEvent, 'emit').mockReturnValue(true);
  });

  afterEach(async () => {
    await kit.waitForPageOperationsToFinish();
    vi.restoreAllMocks();
    mockCore.createProposal.mockReset();
    await configManager.updateConfigs(
      {
        'changeProposal:autoApplyPolicy': undefined,
        'app:aiEnabled': undefined,
      },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    await prisma.changeproposalairecords.deleteMany({
      where: {
        requester: {
          in: [users.requester, users.other, readOnlyUser].map((u) =>
            u._id.toString(),
          ),
        },
      },
    });
    await prisma.changeproposals.deleteMany({
      where: { requester: users.requester._id.toString() },
    });
    await AccessToken.deleteAllTokensByUserId(users.requester._id);
    await mongoose.model('User').deleteMany({ username: READ_ONLY_USERNAME });
    await configManager.updateConfigs(
      {
        'app:auditLogEnabled': undefined,
        'app:auditLogActionGroupSize': undefined,
      },
      { removeIfUndefined: true },
    );
    await kit.tearDown();
  }, 60_000);

  describe('GET /drafts/:id', () => {
    it('returns the held draft to its requester', async () => {
      const { draft, key } = await heldEditDraft('get-draft');
      asUser(users.requester);

      const res = await get(draftUrl(draft._id));

      expect(res.status).toBe(200);
      expect(res.body.draft).toMatchObject({
        id: draft._id,
        state: 'held',
        summary: 'held summary',
        reasons: ['ai-suggested-target'],
        operations: [
          expect.objectContaining({
            key,
            type: 'edit',
            isAiSuggestion: true,
            proposedBody: 'new body of get-draft',
          }),
        ],
        narrowerReadPages: [],
      });
    });

    it('answers another user, a missing id and a malformed id with one identical 404 (Req 7.9)', async () => {
      const { draft } = await heldEditDraft('get-draft-hidden');
      asUser(users.other);

      const ofOther = await get(draftUrl(draft._id));
      const missing = await get(draftUrl(newObjectId()));
      const malformed = await get(draftUrl('not-an-id'));

      for (const res of [ofOther, missing, malformed]) {
        expect(res.status).toBe(404);
        expect(res.body).toEqual(ofOther.body);
      }
      expect(ofOther.body.errors[0].code).toBe('notfound');
    });

    it('accepts a page-read token and rejects an anonymous caller', async () => {
      const { draft } = await heldEditDraft('get-draft-token');

      const anonymous = await get(draftUrl(draft._id));
      const readScope = await get(draftUrl(draft._id)).set(
        'Authorization',
        `Bearer ${pageReadToken}`,
      );

      expect(anonymous.status).toBe(403);
      expect(readScope.status).toBe(200);
    });
  });

  describe('POST /drafts/:id/confirm', () => {
    it('creates the proposal from the selected operations and records CHANGE_PROPOSAL_CREATE on this request with the operator (Req 7.5)', async () => {
      const first = await editOp('confirm-first');
      const second = await editOp('confirm-second');
      const draft = await holdDraft([first, second]);
      const [, secondKey] = (draft.operations ?? []).map((op) => op.key);
      asUser(users.requester);
      const endpoint = draftUrl(draft._id, 'confirm');

      const res = await post(endpoint, confirmBody([secondKey]));

      expect(res.status).toBe(200);
      const { proposalId } = res.body.result;
      const proposal = await kit.reload(proposalId);
      expect(proposal.entry).toBe('ai-chat');
      expect(proposal.operations).toEqual([
        expect.objectContaining({
          type: 'edit',
          pageId: second.type === 'edit' ? second.page.id : undefined,
        }),
      ]);
      expect(await reloadDraft(draft._id)).toMatchObject({
        state: 'proposed',
        proposalId,
      });

      const [row] = await waitForActivitiesAt(endpoint, 1);
      await sleep(ABSENCE_WAIT_MS);
      expect(await activitiesAt(endpoint)).toHaveLength(1);
      expect(row).toMatchObject({
        action: SupportedAction.ACTION_CHANGE_PROPOSAL_CREATE,
        target: proposalId,
        userId: users.requester._id.toString(),
      });
    });

    it('leaves the apply right after creation to its own CHANGE_PROPOSAL_APPLY row, next to the create row', async () => {
      await configManager.updateConfigs({
        'changeProposal:autoApplyPolicy': 'all',
      });
      const { draft, key } = await heldEditDraft('confirm-auto-apply');
      asUser(users.requester);
      const endpoint = draftUrl(draft._id, 'confirm');

      const res = await post(endpoint, confirmBody([key]));

      expect(res.status).toBe(200);
      const { proposalId } = res.body.result;
      await kit.waitForPageOperationsToFinish();
      const rows = await waitForActivitiesAt(endpoint, 2);
      await sleep(ABSENCE_WAIT_MS);
      const settled = await activitiesAt(endpoint);
      expect(settled).toHaveLength(2);
      expect(settled.map((r) => r.action).sort()).toEqual(
        [
          SupportedAction.ACTION_CHANGE_PROPOSAL_APPLY,
          SupportedAction.ACTION_CHANGE_PROPOSAL_CREATE,
        ].sort(),
      );
      for (const r of rows) {
        expect(r).toMatchObject({
          target: proposalId,
          userId: users.requester._id.toString(),
        });
      }
      expect(rows[0].id).not.toBe(rows[1].id);
      expect((await kit.reload(proposalId)).operations[0].status).toBe(
        'applied',
      );
    });

    it('accepts a page-write token and rejects a page-read token and an anonymous caller without recording', async () => {
      const { draft, key } = await heldEditDraft('confirm-token');
      const endpoint = draftUrl(draft._id, 'confirm');

      const anonymous = await post(endpoint, confirmBody([key]));
      const readScope = await post(endpoint, confirmBody([key])).set(
        'Authorization',
        `Bearer ${pageReadToken}`,
      );
      expect(anonymous.status).toBe(403);
      expect(readScope.status).toBe(403);
      await expectNoActivityAt(endpoint);

      const writeScope = await post(endpoint, confirmBody([key])).set(
        'Authorization',
        `Bearer ${pageWriteToken}`,
      );
      expect(writeScope.status).toBe(200);
    });

    it('rejects a read-only user without recording an activity (Req 7.10)', async () => {
      const draft = await holdDraft([await editOp('confirm-read-only')], {
        requester: readOnlyUser,
      });
      const [key] = (draft.operations ?? []).map((op) => op.key);
      asUser(readOnlyUser);
      const endpoint = draftUrl(draft._id, 'confirm');

      const res = await post(endpoint, confirmBody([key]));

      expect(res.status).toBe(400);
      expect(
        (
          await prisma.changeproposalairecords.findDraftForRequester(
            draft._id,
            readOnlyUser._id.toString(),
          )
        )?.state,
      ).toBe('held');
      await expectNoActivityAt(endpoint);
    });

    it('answers another user and a missing id with one identical 404, recording the attempt (Req 7.9)', async () => {
      const { draft, key } = await heldEditDraft('confirm-hidden');
      asUser(users.other);
      const endpoint = draftUrl(draft._id, 'confirm');

      const ofOther = await post(endpoint, confirmBody([key]));
      const missing = await post(
        draftUrl(newObjectId(), 'confirm'),
        confirmBody([key]),
      );

      expect(ofOther.status).toBe(404);
      expect(missing.status).toBe(404);
      expect(missing.body).toEqual(ofOther.body);
      expect(ofOther.body.errors[0].code).toBe('notfound');
      expect((await reloadDraft(draft._id))?.state).toBe('held');
      await expectOneUnsettledAttempt(endpoint);
    });

    it('answers a cancelled draft with 409 not_held', async () => {
      const { draft, key } = await heldEditDraft('confirm-cancelled');
      asUser(users.requester);
      expect((await post(draftUrl(draft._id, 'cancel'))).status).toBe(200);

      const res = await post(
        draftUrl(draft._id, 'confirm'),
        confirmBody([key]),
      );

      expect(res.status).toBe(409);
      expect(res.body.errors[0].code).toBe('not_held');
    });

    it('answers 400 acknowledgement_required when a draft with an incomplete read record is not acknowledged', async () => {
      const draft = await holdDraft([await editOp('confirm-unacked')], {
        holdReasons: ['read-record-incomplete'],
      });
      const [key] = (draft.operations ?? []).map((op) => op.key);
      asUser(users.requester);
      const before = await countProposalsOfRequester();

      const res = await post(
        draftUrl(draft._id, 'confirm'),
        confirmBody([key]),
      );

      expect(res.status).toBe(400);
      expect(res.body.errors[0].code).toBe('acknowledgement_required');
      expect(await countProposalsOfRequester()).toBe(before);
    });

    it('answers 409 needs_reconfirmation with the new list when a read page became narrower (Req 7.6)', async () => {
      const read = await kit.createPage('became-narrower');
      const draft = await holdDraft([await editOp('confirm-recheck')], {
        readPages: [{ pageId: read._id.toString(), path: read.path }],
      });
      const [key] = (draft.operations ?? []).map((op) => op.key);
      await pageModel().updateOne(
        { _id: read._id },
        { grant: PageGrant.GRANT_OWNER, grantedUsers: [users.requester._id] },
      );
      asUser(users.requester);
      const before = await countProposalsOfRequester();

      // Sent twice, as a double submit would: neither acknowledges the page found
      for (const _ of [0, 1]) {
        // biome-ignore lint/performance/noAwaitInLoops: the second request must follow the first
        const res = await post(
          draftUrl(draft._id, 'confirm'),
          confirmBody([key], []),
        );

        expect(res.status).toBe(409);
        expect(res.body.errors[0]).toMatchObject({
          code: 'needs_reconfirmation',
          args: {
            narrowerReadPages: [
              { pageId: read._id.toString(), path: read.path },
            ],
          },
        });
      }
      expect(await countProposalsOfRequester()).toBe(before);

      const acknowledged = await post(
        draftUrl(draft._id, 'confirm'),
        confirmBody([key], [read._id.toString()]),
      );
      expect(acknowledged.status).toBe(200);
      expect(await countProposalsOfRequester()).toBe(before + 1);
    });

    it.each([
      ['an empty selection', () => []],
      ['an unknown key', () => ['00000000-0000-4000-8000-000000000000']],
    ])('answers %s with 400 invalid_selection', async (_label, keysOf) => {
      const { draft } = await heldEditDraft('confirm-invalid-selection');
      asUser(users.requester);

      const res = await post(
        draftUrl(draft._id, 'confirm'),
        confirmBody(keysOf()),
      );

      expect(res.status).toBe(400);
      expect(res.body.errors[0].code).toBe('invalid_selection');
    });

    it.each([
      ['a missing body', () => ({})],
      [
        'keys that are not an array',
        (key: string) => ({ ...confirmBody([key]), includeOperationKeys: key }),
      ],
      [
        'a key that is an object',
        () => ({ ...confirmBody([]), includeOperationKeys: [{ $ne: null }] }),
      ],
      [
        'a boolean acknowledgement',
        (key: string) => ({
          ...confirmBody([key]),
          acknowledgedNarrowerReads: true,
        }),
      ],
      [
        'acknowledged page ids that are not an array',
        (key: string) => ({
          ...confirmBody([key]),
          acknowledgedNarrowerReads: { pageIds: newObjectId() },
        }),
      ],
      [
        'an acknowledgement without page ids',
        (key: string) => ({
          ...confirmBody([key]),
          acknowledgedNarrowerReads: {},
        }),
      ],
      [
        'a malformed acknowledged page id',
        (key: string) => confirmBody([key], ['not-an-object-id']),
      ],
      [
        'more acknowledged page ids than a read record holds',
        (key: string) =>
          confirmBody(
            [key],
            Array.from({ length: MAX_LEDGER_ENTRIES + 1 }, newObjectId),
          ),
      ],
      [
        'an acknowledged page id that is an object',
        (key: string) => ({
          ...confirmBody([key]),
          acknowledgedNarrowerReads: { pageIds: [{ $ne: null }] },
        }),
      ],
      [
        'placements that are not an array',
        (key: string) => ({ ...confirmBody([key]), placements: {} }),
      ],
      [
        'a placement whose parent is not a string',
        (key: string) => ({
          ...confirmBody([key]),
          placements: [{ operationKey: key, parentPath: { $gt: '' } }],
        }),
      ],
      [
        'a placement whose key is missing',
        (key: string) => ({
          ...confirmBody([key]),
          placements: [{ parentPath: '/parent' }],
        }),
      ],
    ])('rejects %s with 400 validation_failed, recording the attempt', async (_label, bodyOf) => {
      const { draft, key } = await heldEditDraft('confirm-validation');
      asUser(users.requester);
      const endpoint = draftUrl(draft._id, 'confirm');

      const res = await post(endpoint, bodyOf(key));

      expect(res.status).toBe(400);
      expect(res.body.errors[0].code).toBe('validation_failed');
      expect((await reloadDraft(draft._id))?.state).toBe('held');
      await expectOneUnsettledAttempt(endpoint);
    });

    describe('when core refuses the creation (design.md「core の誤りの対応表」)', () => {
      const unexpected = { status: 500, code: 'core_unexpected_error' };
      const cases: readonly {
        readonly error: ServiceError;
        readonly status: number;
        readonly code: string;
        // args the error carries; operationKey names the draft's operation
        readonly argsOf: (key: string) => Record<string, unknown> | undefined;
      }[] = [
        {
          error: {
            code: 'input-rejected',
            rejection: { code: 'invalid-operation', index: 0 },
          },
          status: 400,
          code: 'input_rejected',
          argsOf: (key) => ({ operationKey: key, detail: 'invalid-operation' }),
        },
        {
          error: {
            code: 'input-rejected',
            rejection: { code: 'too-many-operations', max: 1 },
          },
          status: 400,
          code: 'input_rejected',
          argsOf: () => ({ detail: 'too-many-operations' }),
        },
        {
          error: { code: 'feature-disabled' },
          status: 400,
          code: 'feature_disabled',
          argsOf: () => undefined,
        },
        {
          error: { code: 'daily-limit-reached', max: 7 },
          status: 400,
          code: 'daily_limit_reached',
          argsOf: () => ({ max: 7 }),
        },
        {
          error: { code: 'target-unavailable', index: 0 },
          status: 409,
          code: 'target_unavailable',
          argsOf: (key) => ({ operationKey: key }),
        },
        {
          error: { code: 'base-revision-mismatch', index: 0 },
          status: 409,
          code: 'base_revision_changed',
          argsOf: (key) => ({ operationKey: key }),
        },
        {
          error: { code: 'user-not-allowed' },
          status: 403,
          code: 'user_not_allowed',
          argsOf: () => undefined,
        },
        {
          error: { code: 'based-on-unavailable' },
          status: 409,
          code: 'based_on_unavailable',
          argsOf: () => undefined,
        },
        {
          // The original's key is never passed on
          error: {
            code: 'based-on-operation-not-eligible',
            operationKey: 'original-key',
          },
          status: 409,
          code: 'based_on_operation_not_eligible',
          argsOf: () => undefined,
        },
        {
          error: { code: 'not-found' },
          ...unexpected,
          argsOf: () => undefined,
        },
        { error: { code: 'not-open' }, ...unexpected, argsOf: () => undefined },
        {
          error: { code: 'reviewers-disabled' },
          ...unexpected,
          argsOf: () => undefined,
        },
        {
          error: { code: 'reviewer-not-found' },
          ...unexpected,
          argsOf: () => undefined,
        },
      ];

      it.each(cases)('maps $error.code to $status $code', async ({
        error,
        status,
        code,
        argsOf,
      }) => {
        mockCore.createProposal.mockResolvedValue({ ok: false, error });
        const { draft, key } = await heldEditDraft(`core-${error.code}`);
        asUser(users.requester);
        const endpoint = draftUrl(draft._id, 'confirm');

        const res = await post(endpoint, confirmBody([key]), appWithMockCore);

        expect(res.status).toBe(status);
        const [body] = res.body.errors;
        expect(body.code).toBe(code);
        expect(body.args).toEqual(argsOf(key));
        expect(mockCore.createProposal).toHaveBeenCalledWith(
          expect.objectContaining({
            entry: 'ai-chat',
            trigger: { kind: 'request', activityId: expect.any(String) },
          }),
        );
        expect((await reloadDraft(draft._id))?.state).toBe('held');
        await expectOneUnsettledAttempt(endpoint);
      });
    });
  });

  describe('POST /drafts/:id/cancel', () => {
    it('cancels the held draft without recording an activity (Req 7.7)', async () => {
      const { draft, key } = await heldEditDraft('cancel');
      asUser(users.requester);
      const endpoint = draftUrl(draft._id, 'cancel');

      const res = await post(endpoint);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({});
      expect((await reloadDraft(draft._id))?.state).toBe('cancelled');
      await expectNoActivityAt(endpoint);
      const confirm = await post(
        draftUrl(draft._id, 'confirm'),
        confirmBody([key]),
      );
      expect(confirm.status).toBe(409);
    });

    it('answers a second cancel with 409 not_held, recording the attempt', async () => {
      const { draft } = await heldEditDraft('cancel-twice');
      asUser(users.requester);
      const endpoint = draftUrl(draft._id, 'cancel');
      expect((await post(endpoint)).status).toBe(200);

      const res = await post(endpoint);

      expect(res.status).toBe(409);
      expect(res.body.errors[0].code).toBe('not_held');
      await expectOneUnsettledAttempt(endpoint);
    });

    it('answers another user and a missing id with one identical 404 (Req 7.9)', async () => {
      const { draft } = await heldEditDraft('cancel-hidden');
      asUser(users.other);

      const ofOther = await post(draftUrl(draft._id, 'cancel'));
      const missing = await post(draftUrl(newObjectId(), 'cancel'));

      expect(ofOther.status).toBe(404);
      expect(missing.body).toEqual(ofOther.body);
      expect(ofOther.body.errors[0].code).toBe('notfound');
      expect((await reloadDraft(draft._id))?.state).toBe('held');
    });

    it('rejects a read-only user without recording an activity', async () => {
      const draft = await holdDraft([await editOp('cancel-read-only')], {
        requester: readOnlyUser,
      });
      asUser(readOnlyUser);
      const endpoint = draftUrl(draft._id, 'cancel');

      const res = await post(endpoint);

      expect(res.status).toBe(400);
      expect(
        (
          await prisma.changeproposalairecords.findDraftForRequester(
            draft._id,
            readOnlyUser._id.toString(),
          )
        )?.state,
      ).toBe('held');
      await expectNoActivityAt(endpoint);
    });
  });

  describe('GET /records/:proposalId', () => {
    const proposedRecord = async (label: string): Promise<string> => {
      const { draft, key } = await heldEditDraft(label);
      asUser(users.requester);
      const res = await post(
        draftUrl(draft._id, 'confirm'),
        confirmBody([key]),
      );
      expect(res.status).toBe(200);
      return res.body.result.proposalId;
    };

    it('returns the AI record to the requester (Req 10.2)', async () => {
      const proposalId = await proposedRecord('record');

      const res = await get(recordUrl(proposalId));

      expect(res.status).toBe(200);
      expect(res.body.record).toMatchObject({
        proposalId,
        summary: 'held summary',
        modelLabel: 'test-model',
        thread: { isDeleted: false },
        readPages: [],
      });
    });

    it('still returns the AI record while the AI feature is disabled (Req 10.6)', async () => {
      const proposalId = await proposedRecord('record-ai-disabled');
      await configManager.updateConfigs({ 'app:aiEnabled': false });

      const res = await get(recordUrl(proposalId));

      expect(res.status).toBe(200);
      expect(res.body.record.proposalId).toBe(proposalId);
    });

    it('answers another user, a proposal without a record and a malformed id with one identical 404 (Req 10.3)', async () => {
      const proposalId = await proposedRecord('record-hidden');
      asUser(users.other);

      const ofOther = await get(recordUrl(proposalId));
      const missing = await get(recordUrl(newObjectId()));
      const malformed = await get(recordUrl('not-an-id'));

      for (const res of [ofOther, missing, malformed]) {
        expect(res.status).toBe(404);
        expect(res.body).toEqual(ofOther.body);
      }
      expect(ofOther.body.errors[0].code).toBe('notfound');
    });
  });
});
