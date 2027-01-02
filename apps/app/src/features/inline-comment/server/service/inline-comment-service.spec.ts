import { Types } from 'mongoose';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { IActivity, SupportedActionType } from '~/interfaces/activity';
import { SupportedAction } from '~/interfaces/activity';
import type { ActivityUser } from '~/server/models/activity';
import type CommentService from '~/server/service/comment';
import type { PrismaClient } from '~/utils/prisma';

import type { InlineCommentServiceDeps } from './inline-comment-service';
import { InlineCommentService } from './inline-comment-service';

// ---------------------------------------------------------------------------
// Test helpers
//
// Row/result fixtures below mirror the real `comments`/`pages` Prisma models
// (prisma/schema.prisma) rather than a hand-written subset — the service
// under test is now typed directly against the generated `PrismaClient`
// (see inline-comment-service.ts), so a fixture missing a real column would
// not be a meaningful stand-in for what Prisma actually returns.
// ---------------------------------------------------------------------------

function makeId(): string {
  return new Types.ObjectId().toString();
}

const actorOf = (id: string): ActivityUser => ({
  _id: id,
  username: `name-of-${id}`,
});

type CommentsRow =
  ReturnType<PrismaClient['comments']['create']> extends Promise<infer R>
    ? R
    : never;
type PagesRow =
  ReturnType<PrismaClient['pages']['create']> extends Promise<infer R>
    ? R
    : never;

function makePageRow(overrides: Partial<PagesRow> = {}): PagesRow {
  const now = new Date();
  return {
    id: makeId(),
    v: 0,
    commentCount: 0,
    createdAt: now,
    creatorId: null,
    deletedAt: null,
    deleteUserId: null,
    descendantCount: 0,
    expandContentWidth: null,
    grant: 1,
    grantedGroups: null,
    grantedUsers: [],
    isEmpty: false,
    lastUpdateUserId: null,
    latestRevisionBodyLength: null,
    liker: [],
    parentId: null,
    path: '/test-page',
    revisionId: null,
    seenUsers: [],
    status: 'published',
    ttlTimestamp: null,
    updatedAt: now,
    wip: null,
    ...overrides,
  } as PagesRow;
}

function makeCommentRow(overrides: Partial<CommentsRow> = {}): CommentsRow {
  const now = new Date();
  return {
    id: makeId(),
    v: 0,
    pageId: makeId(),
    creatorId: makeId(),
    revisionId: null,
    comment: 'nice point',
    commentPosition: -1,
    replyToId: null,
    createdAt: now,
    updatedAt: now,
    isInline: true,
    quote: null,
    prefix: null,
    suffix: null,
    approxOffset: null,
    anchorOriginRevisionId: null,
    resolvedById: null,
    resolvedAt: null,
    ...overrides,
  } as CommentsRow;
}

/** An origin (anchored) inline comment row, as `create()` inserts it. */
function makeCreatedRow(
  overrides: Partial<CommentsRow> & { page?: Partial<PagesRow> } = {},
) {
  const { page, ...rest } = overrides;
  const row = makeCommentRow({
    quote: 'the quoted text',
    prefix: 'preceding context',
    suffix: 'following context',
    approxOffset: 10,
    anchorOriginRevisionId: makeId(),
    ...rest,
  });
  return { ...row, page: makePageRow({ id: row.pageId, ...page }) };
}

/** A reply row, as `createReply()` inserts it (no `page` relation included). */
function makeReplyRow(overrides: Partial<CommentsRow> = {}): CommentsRow {
  return makeCommentRow({
    comment: 'thanks for pointing this out',
    replyToId: makeId(),
    ...overrides,
  });
}

/** An origin (anchored) inline comment row, with no `page` relation. */
function makeOriginRow(overrides: Partial<CommentsRow> = {}): CommentsRow {
  return makeCommentRow({
    quote: 'the quoted text',
    prefix: 'preceding context',
    suffix: 'following context',
    approxOffset: 10,
    anchorOriginRevisionId: makeId(),
    replyToId: null,
    ...overrides,
  });
}

/** The `findUnique` row used to validate a `createReply()` `parentId`. */
function makeParentRow(
  overrides: Partial<CommentsRow> & { page?: Partial<PagesRow> } = {},
) {
  const { page, ...rest } = overrides;
  const row = makeCommentRow({
    isInline: true,
    replyToId: null,
    ...rest,
  });
  return { ...row, page: makePageRow({ id: row.pageId, ...page }) };
}

/** A minimal `IActivity` — the real declared return shape of `createByParameters`. */
function makeActivity(
  action: SupportedActionType = SupportedAction.ACTION_INLINE_COMMENT_CREATE,
): IActivity {
  return { action, createdAt: new Date() };
}

type PickedCommentService = Pick<CommentService, 'prepareMentionNotifications'>;

/**
 * Builds a fully-mocked `InlineCommentServiceDeps` whose happy-path calls
 * resolve immediately, `prisma.comments.create` resolving with `createdRow`.
 */
function makeDeps(
  createdRow: ReturnType<typeof makeCreatedRow>,
): InlineCommentServiceDeps {
  const prisma = mock<PrismaClient>({
    comments: {
      create: vi.fn().mockResolvedValue(createdRow),
      findUnique: vi.fn(),
    },
    activities: {
      createByParameters: vi.fn().mockResolvedValue(makeActivity()),
    },
  });
  const commentService = mock<PickedCommentService>({
    prepareMentionNotifications: vi.fn().mockResolvedValue({
      generatePreNotify: vi.fn(),
      notify: vi.fn().mockResolvedValue(undefined),
    }),
  });
  return {
    prisma,
    commentService,
    updateCommentCount: vi.fn().mockResolvedValue(undefined),
  };
}

/**
 * Builds a fully-mocked `InlineCommentServiceDeps` for `createReply()`
 * happy-path calls: `findUnique` resolves with `parentRow` (an eligible
 * origin comment) and `create` resolves with `replyRow`.
 */
function makeReplyDeps(
  parentRow: ReturnType<typeof makeParentRow>,
  replyRow: CommentsRow,
): InlineCommentServiceDeps {
  const prisma = mock<PrismaClient>({
    comments: {
      findUnique: vi.fn().mockResolvedValue(parentRow),
      create: vi.fn().mockResolvedValue(replyRow),
    },
    activities: {
      createByParameters: vi.fn().mockResolvedValue(makeActivity()),
    },
  });
  const commentService = mock<PickedCommentService>({
    prepareMentionNotifications: vi.fn().mockResolvedValue({
      generatePreNotify: vi.fn(),
      notify: vi.fn().mockResolvedValue(undefined),
    }),
  });
  return {
    prisma,
    commentService,
    updateCommentCount: vi.fn().mockResolvedValue(undefined),
  };
}

/**
 * Builds a fully-mocked `InlineCommentServiceDeps` for `setResolved()`:
 * `findUnique` resolves with `targetRow` (the precondition check's lookup)
 * and `update` resolves with `updatedRow`.
 */
function makeSetResolvedDeps(
  targetRow: CommentsRow | null,
  updatedRow: CommentsRow,
): InlineCommentServiceDeps {
  const prisma = mock<PrismaClient>({
    comments: {
      findUnique: vi.fn().mockResolvedValue(targetRow),
      update: vi.fn().mockResolvedValue(updatedRow),
    },
    activities: {
      createByParameters: vi.fn().mockResolvedValue(makeActivity()),
    },
  });
  const commentService = mock<PickedCommentService>({});
  return {
    prisma,
    commentService,
    updateCommentCount: vi.fn().mockResolvedValue(undefined),
  };
}

/**
 * Builds a fully-mocked `InlineCommentServiceDeps` for `updateComment()` /
 * `updateReply()`: `findUnique` resolves with `targetRow` (the precondition
 * check's lookup) and `update` resolves with `updatedRow` — the same shape
 * as `makeSetResolvedDeps` above, reused here under its own name since these
 * methods have their own precondition semantics (creatorId, not just shape).
 */
function makeUpdateDeps(
  targetRow: CommentsRow | null,
  updatedRow: CommentsRow,
): InlineCommentServiceDeps {
  const prisma = mock<PrismaClient>({
    comments: {
      findUnique: vi.fn().mockResolvedValue(targetRow),
      update: vi.fn().mockResolvedValue(updatedRow),
    },
    activities: {
      createByParameters: vi.fn().mockResolvedValue(makeActivity()),
    },
  });
  const commentService = mock<PickedCommentService>({});
  return {
    prisma,
    commentService,
    updateCommentCount: vi.fn().mockResolvedValue(undefined),
  };
}

/**
 * Builds a fully-mocked `InlineCommentServiceDeps` for `deleteComment()`:
 * `findUnique` resolves with `targetRow` and `removeWithReplies` is a bare
 * `vi.fn()` (deleteComment's postcondition is "called", not a return value).
 */
function makeDeleteCommentDeps(
  targetRow: CommentsRow | null,
): InlineCommentServiceDeps {
  const prisma = mock<PrismaClient>({
    comments: {
      findUnique: vi.fn().mockResolvedValue(targetRow),
      removeWithReplies: vi.fn().mockResolvedValue(undefined),
    },
    activities: {
      createByParameters: vi.fn().mockResolvedValue(makeActivity()),
    },
  });
  const commentService = mock<PickedCommentService>({});
  return {
    prisma,
    commentService,
    updateCommentCount: vi.fn().mockResolvedValue(undefined),
  };
}

/**
 * Builds a fully-mocked `InlineCommentServiceDeps` for `deleteReply()`:
 * `findUnique` resolves with `targetRow`, and `delete`, the reactions
 * `deleteMany` and `$transaction` are stubbed (deleteReply deletes the reply's
 * reactions and the reply in one transaction, not via `removeWithReplies`).
 */
function makeDeleteReplyDeps(
  targetRow: CommentsRow | null,
): InlineCommentServiceDeps {
  const prisma = mock<PrismaClient>({
    comments: {
      findUnique: vi.fn().mockResolvedValue(targetRow),
      delete: vi.fn().mockResolvedValue(targetRow ?? makeReplyRow()),
    },
    commentreactions: {
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    activities: {
      createByParameters: vi.fn().mockResolvedValue(makeActivity()),
    },
    $transaction: vi.fn().mockResolvedValue([]),
  });
  const commentService = mock<PickedCommentService>({});
  return {
    prisma,
    commentService,
    updateCommentCount: vi.fn().mockResolvedValue(undefined),
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('InlineCommentService.create', () => {
  it('保存されるクオート・前後文脈は選択時の原文のまま正規化されない（結合文字を含むケース）', async () => {
    // "é" as "e" + U+0301 COMBINING ACUTE ACCENT — NFC-normalizing this
    // string changes it to a single U+00E9 codepoint, so this reliably
    // detects an unwanted `.normalize()` call anywhere in the write path.
    // Written as explicit \u escapes (base letter + combining mark) — a
    // plain literal here risks being silently NFC-normalized by tooling
    // (editors, some file-write paths) before it ever reaches the test.
    const decomposedQuote = 'éclair';
    const decomposedPrefix = 'á la carte ';
    const decomposedSuffix = ' menu item';

    const pageId = makeId();
    const creatorId = makeId();
    const anchorOriginRevisionId = makeId();

    const createdRow = makeCreatedRow({
      pageId,
      creatorId,
      anchorOriginRevisionId,
      quote: decomposedQuote,
      prefix: decomposedPrefix,
      suffix: decomposedSuffix,
    });
    const deps = makeDeps(createdRow);
    const service = new InlineCommentService(deps);

    const result = await service.create(
      {
        pageId,
        anchorOriginRevisionId,
        comment: 'nice point',
        anchor: {
          quote: decomposedQuote,
          prefix: decomposedPrefix,
          suffix: decomposedSuffix,
          approxOffset: 5,
        },
      },
      actorOf(creatorId),
    );

    // What was actually sent to persistence must be byte-for-byte the
    // original decomposed form.
    const createArgs = vi.mocked(deps.prisma.comments.create).mock
      .calls[0][0] as {
      data: { quote: string; prefix: string; suffix: string };
    };
    expect(createArgs.data.quote).toBe(decomposedQuote);
    expect(createArgs.data.prefix).toBe(decomposedPrefix);
    expect(createArgs.data.suffix).toBe(decomposedSuffix);
    expect(createArgs.data.quote.normalize('NFC')).not.toBe(
      createArgs.data.quote,
    );

    // And the returned domain object reflects the same unnormalized values.
    expect(result.anchor.quote).toBe(decomposedQuote);
    expect(result.anchor.prefix).toBe(decomposedPrefix);
    expect(result.anchor.suffix).toBe(decomposedSuffix);
  });

  it('クオートが空文字の場合はエラーとし、永続化を一切呼び出さない', async () => {
    const createdRow = makeCreatedRow();
    const deps = makeDeps(createdRow);
    const service = new InlineCommentService(deps);

    await expect(
      service.create(
        {
          pageId: makeId(),
          anchorOriginRevisionId: makeId(),
          comment: 'x',
          anchor: { quote: '', prefix: '', suffix: '', approxOffset: 0 },
        },
        actorOf(makeId()),
      ),
    ).rejects.toThrow();

    expect(deps.prisma.comments.create).not.toHaveBeenCalled();
    expect(deps.prisma.activities.createByParameters).not.toHaveBeenCalled();
    expect(
      deps.commentService.prepareMentionNotifications,
    ).not.toHaveBeenCalled();
  });

  it('作成時に渡された anchorOriginRevisionId をそのまま設定する', async () => {
    const anchorOriginRevisionId = makeId();
    const pageId = makeId();
    const creatorId = makeId();
    const createdRow = makeCreatedRow({
      pageId,
      creatorId,
      anchorOriginRevisionId,
    });
    const deps = makeDeps(createdRow);
    const service = new InlineCommentService(deps);

    const result = await service.create(
      {
        pageId,
        anchorOriginRevisionId,
        comment: 'x',
        anchor: { quote: 'q', prefix: 'p', suffix: 's', approxOffset: 0 },
      },
      actorOf(creatorId),
    );

    const createArgs = vi.mocked(deps.prisma.comments.create).mock
      .calls[0][0] as {
      data: { anchorOriginRevisionId: string };
    };
    expect(createArgs.data.anchorOriginRevisionId).toBe(anchorOriginRevisionId);
    expect(result.anchorOriginRevisionId).toBe(anchorOriginRevisionId);
  });

  it('挿入する data に replyToId: null を明示的に含める（省略しない）', async () => {
    // Locks the field-presence contract: an omitted `replyToId` is absent from
    // the MongoDB document, and Prisma's `where: { replyToId: null }` filter does
    // not match an absent field. A mock can't reproduce that Mongo-connector
    // behavior, so this only guards against dropping the explicit null.

    const createdRow = makeCreatedRow();
    const deps = makeDeps(createdRow);
    const service = new InlineCommentService(deps);

    await service.create(
      {
        pageId: makeId(),
        anchorOriginRevisionId: makeId(),
        comment: 'x',
        anchor: { quote: 'q', prefix: 'p', suffix: 's', approxOffset: 0 },
      },
      actorOf(makeId()),
    );

    const createArgs = vi.mocked(deps.prisma.comments.create).mock
      .calls[0][0] as { data: { replyToId?: string | null } };
    expect(createArgs.data).toHaveProperty('replyToId');
    expect(createArgs.data.replyToId).toBeNull();
  });

  it('Activity レコードを発行してから prepareMentionNotifications を呼び出す', async () => {
    const createdRow = makeCreatedRow();
    const deps = makeDeps(createdRow);

    const callOrder: string[] = [];
    vi.mocked(deps.prisma.activities.createByParameters).mockImplementation(
      () => {
        callOrder.push('activity-created');
        return Promise.resolve(makeActivity());
      },
    );
    vi.mocked(
      deps.commentService.prepareMentionNotifications,
    ).mockImplementation(() => {
      callOrder.push('prepare-mention-notifications');
      return Promise.resolve({
        generatePreNotify: vi.fn(),
        notify: vi.fn().mockResolvedValue(undefined),
      });
    });

    const service = new InlineCommentService(deps);
    await service.create(
      {
        pageId: createdRow.pageId,
        anchorOriginRevisionId: createdRow.anchorOriginRevisionId as string,
        comment: 'x',
        anchor: { quote: 'q', prefix: 'p', suffix: 's', approxOffset: 0 },
      },
      actorOf(createdRow.creatorId as string),
    );

    expect(callOrder).toEqual([
      'activity-created',
      'prepare-mention-notifications',
    ]);
  });

  it('作成した Activity の id を prepareMentionNotifications に渡す', async () => {
    const createdRow = makeCreatedRow();
    const deps = makeDeps(createdRow);

    const service = new InlineCommentService(deps);
    await service.create(
      {
        pageId: createdRow.pageId,
        anchorOriginRevisionId: createdRow.anchorOriginRevisionId as string,
        comment: 'x',
        anchor: { quote: 'q', prefix: 'p', suffix: 's', approxOffset: 0 },
      },
      actorOf(createdRow.creatorId as string),
    );

    // The activity id is minted by the service (createByParameters' real
    // declared return type carries no `id`), so the id it sent as the
    // create-payload's `id` field is what must reach
    // prepareMentionNotifications — not anything read off the return value.
    const [sentActivityParams] = vi.mocked(
      deps.prisma.activities.createByParameters,
    ).mock.calls[0];
    const [, , passedActivityId] = vi.mocked(
      deps.commentService.prepareMentionNotifications,
    ).mock.calls[0];
    expect(passedActivityId.toString()).toBe(sentActivityParams.id);
  });
});

describe('InlineCommentService.createReply', () => {
  it('返信でないコメントID（起点コメント自体ではない）を親に指定するとエラーになり、永続化を一切呼び出さない', async () => {
    // Covers all three "not an origin comment" shapes the precondition
    // rejects: a regular non-inline comment, a reply's own id, and a
    // nonexistent id — each must fail the same way.
    const nonOriginParents: (ReturnType<typeof makeParentRow> | null)[] = [
      makeParentRow({ isInline: false, replyToId: null }), // regular comment
      makeParentRow({ isInline: true, replyToId: makeId() }), // a reply itself
      null, // nonexistent id
    ];

    await Promise.all(
      nonOriginParents.map(async (parentRow) => {
        const prisma = mock<PrismaClient>({
          comments: {
            findUnique: vi.fn().mockResolvedValue(parentRow),
            create: vi.fn(),
          },
          activities: { createByParameters: vi.fn() },
        });
        const commentService = mock<PickedCommentService>({
          prepareMentionNotifications: vi.fn(),
        });
        const service = new InlineCommentService({
          prisma,
          commentService,
          updateCommentCount: vi.fn().mockResolvedValue(undefined),
        });

        await expect(
          service.createReply(
            { parentId: makeId(), comment: 'x' },
            actorOf(makeId()),
          ),
        ).rejects.toThrow();

        expect(prisma.comments.create).not.toHaveBeenCalled();
        expect(prisma.activities.createByParameters).not.toHaveBeenCalled();
        expect(
          commentService.prepareMentionNotifications,
        ).not.toHaveBeenCalled();
      }),
    );
  });

  it('起点コメントへの返信を作成すると、アンカー関連フィールドを持たず isInline: true・replyToId が親IDの行として永続化される', async () => {
    const parentId = makeId();
    const pageId = makeId();
    const creatorId = makeId();
    const parentRow = makeParentRow({ id: parentId, pageId });
    const replyRow = makeReplyRow({ pageId, creatorId, replyToId: parentId });
    const deps = makeReplyDeps(parentRow, replyRow);
    const service = new InlineCommentService(deps);

    const result = await service.createReply(
      { parentId, comment: replyRow.comment },
      actorOf(creatorId),
    );

    const createArgs = vi.mocked(deps.prisma.comments.create).mock
      .calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(createArgs.data).toMatchObject({
      pageId,
      creatorId,
      comment: replyRow.comment,
      isInline: true,
      replyToId: parentId,
    });
    // No anchor-related field is present on the insert payload — the
    // returned domain object mirrors this by not carrying anchor fields at
    // all (design.md Postconditions, requirement 1.9).
    expect(createArgs.data).not.toHaveProperty('quote');
    expect(createArgs.data).not.toHaveProperty('prefix');
    expect(createArgs.data).not.toHaveProperty('suffix');
    expect(createArgs.data).not.toHaveProperty('approxOffset');
    expect(createArgs.data).not.toHaveProperty('anchorOriginRevisionId');
    // No `page` relation is requested on the reply insert — see
    // inline-comment-service.ts's createReply() doc.
    expect(createArgs).not.toHaveProperty('include');

    expect(result).toEqual({
      id: replyRow.id,
      pageId,
      creatorId,
      creator: null,
      comment: replyRow.comment,
      replyToId: parentId,
      createdAt: replyRow.createdAt,
      updatedAt: replyRow.updatedAt,
    });
  });

  it('返信作成先のページIDは親コメントのpageIdを用いる（リクエスト側からは受け取らない）', async () => {
    const parentId = makeId();
    const parentPageId = makeId();
    const parentRow = makeParentRow({ id: parentId, pageId: parentPageId });
    const replyRow = makeReplyRow({
      pageId: parentPageId,
      replyToId: parentId,
    });
    const deps = makeReplyDeps(parentRow, replyRow);
    const service = new InlineCommentService(deps);

    await service.createReply({ parentId, comment: 'x' }, actorOf(makeId()));

    const createArgs = vi.mocked(deps.prisma.comments.create).mock
      .calls[0][0] as {
      data: { pageId: string };
    };
    expect(createArgs.data.pageId).toBe(parentPageId);
  });

  it('Activity レコードを発行してから prepareMentionNotifications を呼び出す', async () => {
    const parentId = makeId();
    const parentRow = makeParentRow({ id: parentId });
    const replyRow = makeReplyRow({
      pageId: parentRow.pageId,
      replyToId: parentId,
    });

    const deps = makeReplyDeps(parentRow, replyRow);

    const callOrder: string[] = [];
    vi.mocked(deps.prisma.activities.createByParameters).mockImplementation(
      () => {
        callOrder.push('activity-created');
        return Promise.resolve(
          makeActivity(SupportedAction.ACTION_INLINE_COMMENT_REPLY),
        );
      },
    );
    vi.mocked(
      deps.commentService.prepareMentionNotifications,
    ).mockImplementation(() => {
      callOrder.push('prepare-mention-notifications');
      return Promise.resolve({
        generatePreNotify: vi.fn(),
        notify: vi.fn().mockResolvedValue(undefined),
      });
    });

    const service = new InlineCommentService(deps);
    await service.createReply({ parentId, comment: 'x' }, actorOf(makeId()));

    expect(callOrder).toEqual([
      'activity-created',
      'prepare-mention-notifications',
    ]);
  });
});

describe('InlineCommentService.setResolved', () => {
  it('未解決の起点コメントを解決済みにすると、操作者と日時を記録し ACTION_INLINE_COMMENT_RESOLVE の Activity を発行する', async () => {
    const id = makeId();
    const actorId = makeId();
    const targetRow = makeOriginRow({
      id,
      resolvedById: null,
      resolvedAt: null,
    });
    const updatedRow = makeOriginRow({
      id,
      pageId: targetRow.pageId,
      resolvedById: actorId,
      resolvedAt: new Date(),
    });
    const deps = makeSetResolvedDeps(targetRow, updatedRow);
    const service = new InlineCommentService(deps);

    const result = await service.setResolved(id, true, actorOf(actorId));

    const updateArgs = vi.mocked(deps.prisma.comments.update).mock
      .calls[0][0] as { where: { id: string }; data: Record<string, unknown> };
    expect(updateArgs.where).toEqual({ id });
    expect(updateArgs.data.resolvedById).toBe(actorId);
    expect(updateArgs.data.resolvedAt).toBeInstanceOf(Date);

    expect(result.resolvedById).toBe(actorId);
    expect(result.resolvedAt).toBeInstanceOf(Date);

    const [activityParams] = vi.mocked(
      deps.prisma.activities.createByParameters,
    ).mock.calls[0];
    expect(activityParams.action).toBe(
      SupportedAction.ACTION_INLINE_COMMENT_RESOLVE,
    );
    expect(activityParams.user).toEqual(actorOf(actorId));

    // Unlike create()/createReply(), the resolve toggle does not kick off
    // mention notifications — see setResolved()'s doc for why (design.md's
    // Requirements Traceability table lists no notification integration for
    // requirements 4.1-4.4).
    expect(
      deps.commentService.prepareMentionNotifications,
    ).not.toHaveBeenCalled();
  });

  it('解決済みの起点コメントを未解決に戻すと、resolvedById・resolvedAt を両方 null に戻し ACTION_INLINE_COMMENT_UNRESOLVE の Activity を発行する', async () => {
    const id = makeId();
    const actorId = makeId();
    const targetRow = makeOriginRow({
      id,
      resolvedById: makeId(),
      resolvedAt: new Date(),
    });
    const updatedRow = makeOriginRow({
      id,
      pageId: targetRow.pageId,
      resolvedById: null,
      resolvedAt: null,
    });
    const deps = makeSetResolvedDeps(targetRow, updatedRow);
    const service = new InlineCommentService(deps);

    const result = await service.setResolved(id, false, actorOf(actorId));

    const updateArgs = vi.mocked(deps.prisma.comments.update).mock
      .calls[0][0] as { where: { id: string }; data: Record<string, unknown> };
    expect(updateArgs.data.resolvedById).toBeNull();
    expect(updateArgs.data.resolvedAt).toBeNull();

    expect(result.resolvedById).toBeNull();
    expect(result.resolvedAt).toBeNull();

    const [activityParams] = vi.mocked(
      deps.prisma.activities.createByParameters,
    ).mock.calls[0];
    expect(activityParams.action).toBe(
      SupportedAction.ACTION_INLINE_COMMENT_UNRESOLVE,
    );
  });

  it('未解決→解決→未解決と状態遷移できる（1つの行に対する2回の呼び出しの連鎖として検証する）', async () => {
    const id = makeId();
    const actorId = makeId();

    // A single mutable row backs both findUnique and update across both
    // calls, so the second call genuinely observes the first call's write —
    // not two independent, pre-scripted mocks that happen to assert the same
    // things as the two tests above.
    let row = makeOriginRow({ id, resolvedById: null, resolvedAt: null });

    const prisma = mock<PrismaClient>({
      comments: {
        findUnique: vi.fn().mockImplementation(() => Promise.resolve(row)),
        update: vi.fn().mockImplementation(({ data }) => {
          row = { ...row, ...data };
          return Promise.resolve(row);
        }),
      },
      activities: {
        createByParameters: vi.fn().mockResolvedValue(makeActivity()),
      },
    });
    const commentService = mock<PickedCommentService>({});
    const service = new InlineCommentService({
      prisma,
      commentService,
      updateCommentCount: vi.fn().mockResolvedValue(undefined),
    });

    const resolvedResult = await service.setResolved(
      id,
      true,
      actorOf(actorId),
    );
    expect(resolvedResult.resolvedById).toBe(actorId);
    expect(resolvedResult.resolvedAt).not.toBeNull();

    const unresolvedResult = await service.setResolved(
      id,
      false,
      actorOf(actorId),
    );
    expect(unresolvedResult.resolvedById).toBeNull();
    expect(unresolvedResult.resolvedAt).toBeNull();
  });

  it('起点コメントでないID（通常コメント／返信自身／存在しないID）を指定するとエラーになり、永続化を一切呼び出さない', async () => {
    // Mirrors createReply()'s precondition test above — the same three
    // non-origin shapes must all be rejected here too.
    const nonOriginTargets: (CommentsRow | null)[] = [
      makeOriginRow({ isInline: false, replyToId: null }), // regular comment
      makeOriginRow({ replyToId: makeId() }), // a reply itself
      null, // nonexistent id
    ];

    await Promise.all(
      nonOriginTargets.map(async (targetRow) => {
        const deps = makeSetResolvedDeps(targetRow, makeOriginRow());
        const service = new InlineCommentService(deps);

        await expect(
          service.setResolved(makeId(), true, actorOf(makeId())),
        ).rejects.toThrow();

        expect(deps.prisma.comments.update).not.toHaveBeenCalled();
        expect(
          deps.prisma.activities.createByParameters,
        ).not.toHaveBeenCalled();
      }),
    );
  });
});

describe('InlineCommentService.updateComment', () => {
  it('起点コメントでない行（通常コメント／返信自身／存在しないID）を指定するとエラーになり、永続化を一切呼び出さない', async () => {
    const nonOriginTargets: (CommentsRow | null)[] = [
      makeOriginRow({ isInline: false, replyToId: null }),
      makeOriginRow({ replyToId: makeId() }),
      null,
    ];

    await Promise.all(
      nonOriginTargets.map(async (targetRow) => {
        const deps = makeUpdateDeps(targetRow, makeOriginRow());
        const service = new InlineCommentService(deps);

        await expect(
          service.updateComment(makeId(), 'edited', actorOf(makeId())),
        ).rejects.toThrow();

        expect(deps.prisma.comments.update).not.toHaveBeenCalled();
        expect(
          deps.prisma.activities.createByParameters,
        ).not.toHaveBeenCalled();
      }),
    );
  });

  it('投稿者本人以外が更新を試みるとエラーになり、永続化を一切呼び出さない', async () => {
    const id = makeId();
    const creatorId = makeId();
    const otherActorId = makeId();
    const targetRow = makeOriginRow({ id, creatorId });
    const deps = makeUpdateDeps(targetRow, targetRow);
    const service = new InlineCommentService(deps);

    await expect(
      service.updateComment(id, 'edited', actorOf(otherActorId)),
    ).rejects.toThrow();

    expect(deps.prisma.comments.update).not.toHaveBeenCalled();
    expect(deps.prisma.activities.createByParameters).not.toHaveBeenCalled();
  });

  it('投稿者本人が起点コメントの本文を更新すると、comment だけが変わり anchor・resolvedAt はそのまま保たれ ACTION_INLINE_COMMENT_UPDATE を発行する', async () => {
    const id = makeId();
    const creatorId = makeId();
    const targetRow = makeOriginRow({
      id,
      creatorId,
      quote: 'original quote',
      resolvedById: null,
      resolvedAt: null,
    });
    const updatedRow = makeOriginRow({
      ...targetRow,
      comment: 'edited comment',
    });
    const deps = makeUpdateDeps(targetRow, updatedRow);
    const service = new InlineCommentService(deps);

    const result = await service.updateComment(
      id,
      'edited comment',
      actorOf(creatorId),
    );

    const updateArgs = vi.mocked(deps.prisma.comments.update).mock
      .calls[0][0] as { where: { id: string }; data: Record<string, unknown> };
    expect(updateArgs.where).toEqual({ id });
    expect(updateArgs.data).toEqual({ comment: 'edited comment' });

    expect(result.comment).toBe('edited comment');
    // Invariant: anchor/resolvedAt/resolvedById are untouched by this method.
    expect(result.anchor.quote).toBe('original quote');
    expect(result.resolvedAt).toBeNull();
    expect(result.resolvedById).toBeNull();

    const [activityParams] = vi.mocked(
      deps.prisma.activities.createByParameters,
    ).mock.calls[0];
    expect(activityParams.action).toBe(
      SupportedAction.ACTION_INLINE_COMMENT_UPDATE,
    );
    expect(activityParams.user).toEqual(actorOf(creatorId));
  });
});

describe('InlineCommentService.updateReply', () => {
  it('返信でない行（起点コメント自体／存在しないID）を指定するとエラーになり、永続化を一切呼び出さない', async () => {
    const nonReplyTargets: (CommentsRow | null)[] = [
      makeOriginRow({ replyToId: null }),
      null,
    ];

    await Promise.all(
      nonReplyTargets.map(async (targetRow) => {
        const deps = makeUpdateDeps(targetRow, makeReplyRow());
        const service = new InlineCommentService(deps);

        await expect(
          service.updateReply(makeId(), 'edited', actorOf(makeId())),
        ).rejects.toThrow();

        expect(deps.prisma.comments.update).not.toHaveBeenCalled();
        expect(
          deps.prisma.activities.createByParameters,
        ).not.toHaveBeenCalled();
      }),
    );
  });

  it('投稿者本人以外が返信の更新を試みるとエラーになり、永続化を一切呼び出さない', async () => {
    const id = makeId();
    const creatorId = makeId();
    const otherActorId = makeId();
    const targetRow = makeReplyRow({ id, creatorId, replyToId: makeId() });
    const deps = makeUpdateDeps(targetRow, targetRow);
    const service = new InlineCommentService(deps);

    await expect(
      service.updateReply(id, 'edited', actorOf(otherActorId)),
    ).rejects.toThrow();

    expect(deps.prisma.comments.update).not.toHaveBeenCalled();
    expect(deps.prisma.activities.createByParameters).not.toHaveBeenCalled();
  });

  it('投稿者本人が返信の本文を更新すると comment が変わり ACTION_INLINE_COMMENT_REPLY_UPDATE を発行する', async () => {
    const id = makeId();
    const creatorId = makeId();
    const parentId = makeId();
    const targetRow = makeReplyRow({ id, creatorId, replyToId: parentId });
    const updatedRow = { ...targetRow, comment: 'edited reply' };
    const deps = makeUpdateDeps(targetRow, updatedRow);
    const service = new InlineCommentService(deps);

    const result = await service.updateReply(
      id,
      'edited reply',
      actorOf(creatorId),
    );

    const updateArgs = vi.mocked(deps.prisma.comments.update).mock
      .calls[0][0] as { where: { id: string }; data: Record<string, unknown> };
    expect(updateArgs.where).toEqual({ id });
    expect(updateArgs.data).toEqual({ comment: 'edited reply' });

    expect(result.comment).toBe('edited reply');
    expect(result.replyToId).toBe(parentId);

    const [activityParams] = vi.mocked(
      deps.prisma.activities.createByParameters,
    ).mock.calls[0];
    expect(activityParams.action).toBe(
      SupportedAction.ACTION_INLINE_COMMENT_REPLY_UPDATE,
    );
    expect(activityParams.user).toEqual(actorOf(creatorId));
  });
});

describe('InlineCommentService.deleteComment', () => {
  it('起点コメントでない行（通常コメント／返信自身／存在しないID）を指定するとエラーになり、永続化を一切呼び出さない', async () => {
    const nonOriginTargets: (CommentsRow | null)[] = [
      makeOriginRow({ isInline: false, replyToId: null }),
      makeOriginRow({ replyToId: makeId() }),
      null,
    ];

    await Promise.all(
      nonOriginTargets.map(async (targetRow) => {
        const deps = makeDeleteCommentDeps(targetRow);
        const service = new InlineCommentService(deps);

        await expect(
          service.deleteComment(makeId(), actorOf(makeId())),
        ).rejects.toThrow();

        expect(deps.prisma.comments.removeWithReplies).not.toHaveBeenCalled();
        expect(
          deps.prisma.activities.createByParameters,
        ).not.toHaveBeenCalled();
      }),
    );
  });

  it('投稿者本人以外が削除を試みるとエラーになり、永続化を一切呼び出さない', async () => {
    const id = makeId();
    const creatorId = makeId();
    const otherActorId = makeId();
    const targetRow = makeOriginRow({ id, creatorId });
    const deps = makeDeleteCommentDeps(targetRow);
    const service = new InlineCommentService(deps);

    await expect(
      service.deleteComment(id, actorOf(otherActorId)),
    ).rejects.toThrow();

    expect(deps.prisma.comments.removeWithReplies).not.toHaveBeenCalled();
    expect(deps.prisma.activities.createByParameters).not.toHaveBeenCalled();
  });

  it('投稿者本人が起点コメントを削除すると removeWithReplies が呼ばれ（返信も道連れに削除され）ACTION_INLINE_COMMENT_DELETE を発行する', async () => {
    const id = makeId();
    const creatorId = makeId();
    const targetRow = makeOriginRow({ id, creatorId });
    const deps = makeDeleteCommentDeps(targetRow);
    const service = new InlineCommentService(deps);

    await service.deleteComment(id, actorOf(creatorId));

    expect(deps.prisma.comments.removeWithReplies).toHaveBeenCalledWith(id);

    const [activityParams] = vi.mocked(
      deps.prisma.activities.createByParameters,
    ).mock.calls[0];
    expect(activityParams.action).toBe(
      SupportedAction.ACTION_INLINE_COMMENT_DELETE,
    );
    expect(activityParams.user).toEqual(actorOf(creatorId));
  });
});

describe('InlineCommentService.deleteReply', () => {
  it('返信でない行（起点コメント自体／存在しないID）を指定するとエラーになり、永続化を一切呼び出さない', async () => {
    const nonReplyTargets: (CommentsRow | null)[] = [
      makeOriginRow({ replyToId: null }),
      null,
    ];

    await Promise.all(
      nonReplyTargets.map(async (targetRow) => {
        const deps = makeDeleteReplyDeps(targetRow);
        const service = new InlineCommentService(deps);

        await expect(
          service.deleteReply(makeId(), actorOf(makeId())),
        ).rejects.toThrow();

        expect(deps.prisma.comments.delete).not.toHaveBeenCalled();
        expect(
          deps.prisma.activities.createByParameters,
        ).not.toHaveBeenCalled();
      }),
    );
  });

  it('投稿者本人以外が返信の削除を試みるとエラーになり、永続化を一切呼び出さない', async () => {
    const id = makeId();
    const creatorId = makeId();
    const otherActorId = makeId();
    const targetRow = makeReplyRow({ id, creatorId, replyToId: makeId() });
    const deps = makeDeleteReplyDeps(targetRow);
    const service = new InlineCommentService(deps);

    await expect(
      service.deleteReply(id, actorOf(otherActorId)),
    ).rejects.toThrow();

    expect(deps.prisma.comments.delete).not.toHaveBeenCalled();
    expect(deps.prisma.activities.createByParameters).not.toHaveBeenCalled();
  });

  it('投稿者本人が返信を削除すると自分自身だけを prisma.comments.delete で削除し（removeWithReplies は使わず）ACTION_INLINE_COMMENT_REPLY_DELETE を発行する', async () => {
    const id = makeId();
    const creatorId = makeId();
    const parentId = makeId();
    const targetRow = makeReplyRow({ id, creatorId, replyToId: parentId });
    const deps = makeDeleteReplyDeps(targetRow);
    const service = new InlineCommentService(deps);

    await service.deleteReply(id, actorOf(creatorId));

    expect(deps.prisma.comments.delete).toHaveBeenCalledWith({
      where: { id },
    });
    // A reply has no replies to cascade to: only deleteComment uses removeWithReplies.
    expect(deps.prisma.comments.removeWithReplies).not.toHaveBeenCalled();

    const [activityParams] = vi.mocked(
      deps.prisma.activities.createByParameters,
    ).mock.calls[0];
    expect(activityParams.action).toBe(
      SupportedAction.ACTION_INLINE_COMMENT_REPLY_DELETE,
    );
    expect(activityParams.user).toEqual(actorOf(creatorId));
  });
});

describe('InlineCommentService page comment count refresh', () => {
  const originInput = (pageId: string) => ({
    pageId,
    anchorOriginRevisionId: makeId(),
    comment: 'c',
    anchor: { quote: 'q', prefix: '', suffix: '', approxOffset: 0 },
  });

  const rejectCount = (deps: InlineCommentServiceDeps) => {
    vi.mocked(deps.updateCommentCount).mockRejectedValue(new Error('db down'));
  };

  it('create は成功後に、そのページの件数更新を完了まで待って呼ぶ', async () => {
    const pageId = makeId();
    const deps = makeDeps(makeCreatedRow({ pageId }));
    let settled = false;
    vi.mocked(deps.updateCommentCount).mockImplementation(async () => {
      await Promise.resolve();
      settled = true;
    });

    await new InlineCommentService(deps).create(
      originInput(pageId),
      actorOf(makeId()),
    );

    expect(deps.updateCommentCount).toHaveBeenCalledWith(pageId);
    expect(settled).toBe(true);
  });

  it('create の入力検証で失敗したときは件数更新を呼ばない', async () => {
    const deps = makeDeps(makeCreatedRow());
    await expect(
      new InlineCommentService(deps).create(
        {
          ...originInput(makeId()),
          anchor: { quote: '', prefix: '', suffix: '', approxOffset: 0 },
        },
        actorOf(makeId()),
      ),
    ).rejects.toThrow();
    expect(deps.updateCommentCount).not.toHaveBeenCalled();
  });

  it('件数更新が失敗しても create は作成結果を返す', async () => {
    const createdRow = makeCreatedRow();
    const deps = makeDeps(createdRow);
    rejectCount(deps);

    const result = await new InlineCommentService(deps).create(
      originInput(createdRow.pageId),
      actorOf(makeId()),
    );

    expect(result.id).toBe(createdRow.id);
  });

  it('createReply は親のページの件数更新を呼び、失敗しても返信を返す', async () => {
    const parentRow = makeParentRow();
    const replyRow = makeReplyRow({ pageId: parentRow.pageId });
    const deps = makeReplyDeps(parentRow, replyRow);
    rejectCount(deps);

    const result = await new InlineCommentService(deps).createReply(
      { parentId: parentRow.id, comment: 'r' },
      actorOf(makeId()),
    );

    expect(deps.updateCommentCount).toHaveBeenCalledWith(parentRow.pageId);
    expect(result.id).toBe(replyRow.id);
  });

  it('deleteComment は削除後に件数更新を呼び、失敗しても削除は成功する', async () => {
    const creatorId = makeId();
    const targetRow = makeOriginRow({ creatorId });
    const deps = makeDeleteCommentDeps(targetRow);
    rejectCount(deps);

    await expect(
      new InlineCommentService(deps).deleteComment(
        targetRow.id,
        actorOf(creatorId),
      ),
    ).resolves.toBeUndefined();

    expect(deps.updateCommentCount).toHaveBeenCalledWith(targetRow.pageId);
  });

  it('deleteReply は削除後に件数更新を呼び、失敗しても削除は成功する', async () => {
    const creatorId = makeId();
    const targetRow = makeReplyRow({ creatorId });
    const deps = makeDeleteReplyDeps(targetRow);
    rejectCount(deps);

    await expect(
      new InlineCommentService(deps).deleteReply(
        targetRow.id,
        actorOf(creatorId),
      ),
    ).resolves.toBeUndefined();

    expect(deps.updateCommentCount).toHaveBeenCalledWith(targetRow.pageId);
  });

  describe('アクティビティの記録が失敗しても、書き込み済みのコメントの件数は更新される', () => {
    const activityError = new Error('activity down');
    const rejectActivity = (deps: InlineCommentServiceDeps) => {
      vi.mocked(deps.prisma.activities.createByParameters).mockRejectedValue(
        activityError,
      );
    };

    it('create', async () => {
      const pageId = makeId();
      const deps = makeDeps(makeCreatedRow({ pageId }));
      rejectActivity(deps);

      await expect(
        new InlineCommentService(deps).create(
          originInput(pageId),
          actorOf(makeId()),
        ),
      ).rejects.toBe(activityError);

      expect(deps.updateCommentCount).toHaveBeenCalledWith(pageId);
    });

    it('createReply', async () => {
      const parentRow = makeParentRow();
      const replyRow = makeReplyRow({ pageId: parentRow.pageId });
      const deps = makeReplyDeps(parentRow, replyRow);
      rejectActivity(deps);

      await expect(
        new InlineCommentService(deps).createReply(
          { parentId: parentRow.id, comment: 'r' },
          actorOf(makeId()),
        ),
      ).rejects.toBe(activityError);

      expect(deps.updateCommentCount).toHaveBeenCalledWith(parentRow.pageId);
    });

    it('deleteComment', async () => {
      const creatorId = makeId();
      const targetRow = makeOriginRow({ creatorId });
      const deps = makeDeleteCommentDeps(targetRow);
      rejectActivity(deps);

      await expect(
        new InlineCommentService(deps).deleteComment(
          targetRow.id,
          actorOf(creatorId),
        ),
      ).rejects.toBe(activityError);

      expect(deps.updateCommentCount).toHaveBeenCalledWith(targetRow.pageId);
    });

    it('deleteReply', async () => {
      const creatorId = makeId();
      const targetRow = makeReplyRow({ creatorId });
      const deps = makeDeleteReplyDeps(targetRow);
      rejectActivity(deps);

      await expect(
        new InlineCommentService(deps).deleteReply(
          targetRow.id,
          actorOf(creatorId),
        ),
      ).rejects.toBe(activityError);

      expect(deps.updateCommentCount).toHaveBeenCalledWith(targetRow.pageId);
    });
  });

  it('削除の前提条件に失敗したときは件数更新を呼ばない', async () => {
    const deps = makeDeleteCommentDeps(null);
    await expect(
      new InlineCommentService(deps).deleteComment(makeId(), actorOf(makeId())),
    ).rejects.toThrow();
    expect(deps.updateCommentCount).not.toHaveBeenCalled();
  });

  it('解決の切り替えと編集では件数更新を呼ばない', async () => {
    const creatorId = makeId();
    const origin = makeOriginRow({ creatorId });
    const reply = makeReplyRow({ creatorId });

    const resolveDeps = makeSetResolvedDeps(origin, origin);
    await new InlineCommentService(resolveDeps).setResolved(
      origin.id,
      true,
      actorOf(creatorId),
    );
    const updateDeps = makeUpdateDeps(origin, origin);
    await new InlineCommentService(updateDeps).updateComment(
      origin.id,
      'edited',
      actorOf(creatorId),
    );
    const replyDeps = makeUpdateDeps(reply, reply);
    await new InlineCommentService(replyDeps).updateReply(
      reply.id,
      'edited',
      actorOf(creatorId),
    );

    expect(resolveDeps.updateCommentCount).not.toHaveBeenCalled();
    expect(updateDeps.updateCommentCount).not.toHaveBeenCalled();
    expect(replyDeps.updateCommentCount).not.toHaveBeenCalled();
  });
});
