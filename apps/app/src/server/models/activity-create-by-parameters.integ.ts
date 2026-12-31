/**
 * Integration tests — createByParameters persists attachment snapshot fields
 * (the cascade-deletion save gate).
 *
 * Contract under test (design.md "Testing Strategy > 保存口の直接検証 (C1 ガード)"):
 * an ISnapshot passed to `prisma.activities.createByParameters` must actually
 * reach the persisted `snapshot` composite. The pre-fix implementation
 * hand-built `{ id, username }` and silently dropped the attachment fields
 * (design.md Overview「型は通るが保存されない」), so every assertion here READS
 * THE RECORD BACK FROM THE REAL DATABASE via an independent query — never the
 * builder/service return value.
 *
 *   - req 2.1 / 3.3: originalName / pagePath / pageId / fileSize are persisted.
 *   - req 2.3-adjacent: a partial attachment snapshot (builder could not
 *     resolve some fields) persists the provided fields only.
 *   - req 4.2: username-only snapshots and snapshot-less calls keep working
 *     (backward compatibility of the write path).
 *
 * Requires a real MongoDB (wired by vitest.workspace.mts integ setup; in the
 * devcontainer run with MONGO_URI pointing at mongo:27017/rs0 — per-worker DB
 * isolation is applied by test/setup/mongo + test/setup/prisma).
 *
 * Requirements: 2.1, 3.3, 4.2
 * Design: Boundary Commitments > This Spec Owns (createByParameters 改修・書き込み口の
 *   パラメータ型拡張), Testing Strategy (保存口の直接検証 C1 ガード)
 */

import { Types } from 'mongoose';

import {
  SupportedAction,
  SupportedEventModel,
  SupportedTargetModel,
} from '~/interfaces/activity';
import { buildActivityListWhere } from '~/server/routes/apiv3/build-activity-list-where';
import { settleActivityRecord } from '~/server/service/activity/settle-activity-record';
import { prisma } from '~/utils/prisma';

// Sentinel values so cleanup deletes only this suite's rows.
const TEST_IP = '10.0.0.73';
const TEST_ENDPOINT = '/test/create-by-parameters';

describe('createByParameters — snapshot persistence (read back from DB)', () => {
  beforeEach(async () => {
    await prisma.activities.deleteMany({ where: { ip: TEST_IP } });
  });

  afterAll(async () => {
    await prisma.activities.deleteMany({ where: { ip: TEST_IP } });
  });

  it('req 2.1/3.3 — persists all four attachment fields of an AttachmentRemoveSnapshot', async () => {
    // Arrange: an attachment-removal snapshot as the cascade path builds it
    const pageId = new Types.ObjectId().toHexString();
    const attachmentId = new Types.ObjectId().toHexString();

    // Act: create through the save gate under test
    await prisma.activities.createByParameters({
      action: SupportedAction.ACTION_ATTACHMENT_REMOVE,
      ip: TEST_IP,
      endpoint: TEST_ENDPOINT,
      user: {
        _id: new Types.ObjectId().toHexString(),
        username: 'alice',
      },
      target: attachmentId,
      targetModel: SupportedTargetModel.MODEL_ATTACHMENT,
      snapshot: {
        originalName: 'design-v2.pdf',
        pagePath: '/Sandbox/specs',
        pageId,
        fileSize: 34567,
      },
    });

    // Assert: read the record back from the real DB (NOT the return value)
    const persisted = await prisma.activities.findFirst({
      where: { ip: TEST_IP, action: SupportedAction.ACTION_ATTACHMENT_REMOVE },
    });
    expect(persisted).not.toBeNull();
    expect(persisted?.snapshot).toMatchObject({
      username: 'alice',
      originalName: 'design-v2.pdf',
      pagePath: '/Sandbox/specs',
      pageId,
      fileSize: 34567,
    });
    // The composite _id is still generated for the snapshot subdocument
    expect(typeof persisted?.snapshot.id).toBe('string');
    expect(persisted?.snapshot.id.length).toBeGreaterThan(0);
  });

  it('req 2.1/3.3 — a partial attachment snapshot persists provided fields and leaves the rest unset', async () => {
    // Arrange/Act: builders omit fields they cannot resolve (e.g. page already
    // gone); the save gate must persist what it received without inventing values
    await prisma.activities.createByParameters({
      action: SupportedAction.ACTION_ATTACHMENT_REMOVE,
      ip: TEST_IP,
      endpoint: TEST_ENDPOINT,
      user: {
        _id: new Types.ObjectId().toHexString(),
        username: 'carol',
      },
      snapshot: {
        originalName: 'orphan.png',
        fileSize: 111,
      },
    });

    // Assert: read back — provided fields persisted, absent ones read as null
    const persisted = await prisma.activities.findFirst({
      where: { ip: TEST_IP, action: SupportedAction.ACTION_ATTACHMENT_REMOVE },
    });
    expect(persisted).not.toBeNull();
    expect(persisted?.snapshot).toMatchObject({
      username: 'carol',
      originalName: 'orphan.png',
      fileSize: 111,
    });
    // Prisma materializes missing optional composite fields as null on read
    expect(persisted?.snapshot.pagePath).toBeNull();
    expect(persisted?.snapshot.pageId).toBeNull();
  });

  it('persists the emoji of a CommentReactionSnapshot together with the username', async () => {
    const commentId = new Types.ObjectId().toHexString();

    await prisma.activities.createByParameters({
      action: SupportedAction.ACTION_COMMENT_REACTION_ADD,
      ip: TEST_IP,
      endpoint: TEST_ENDPOINT,
      user: {
        _id: new Types.ObjectId().toHexString(),
        username: 'alice',
      },
      target: new Types.ObjectId().toHexString(),
      targetModel: SupportedTargetModel.MODEL_PAGE,
      event: commentId,
      eventModel: SupportedEventModel.MODEL_COMMENT,
      snapshot: { emoji: 'thumbsup' },
    });

    const persisted = await prisma.activities.findFirst({
      where: {
        ip: TEST_IP,
        action: SupportedAction.ACTION_COMMENT_REACTION_ADD,
      },
    });
    expect(persisted?.snapshot).toMatchObject({
      username: 'alice',
      emoji: 'thumbsup',
    });
  });

  it('leaves the emoji unset on snapshots that carry none, and keeps attachment fields as they were', async () => {
    await prisma.activities.createByParameters({
      action: SupportedAction.ACTION_ATTACHMENT_REMOVE,
      ip: TEST_IP,
      endpoint: TEST_ENDPOINT,
      snapshot: { username: 'dave', originalName: 'a.png', fileSize: 5 },
    });

    const persisted = await prisma.activities.findFirst({
      where: { ip: TEST_IP, action: SupportedAction.ACTION_ATTACHMENT_REMOVE },
    });
    expect(persisted?.snapshot).toMatchObject({
      username: 'dave',
      originalName: 'a.png',
      fileSize: 5,
    });
    expect(persisted?.snapshot.emoji).toBeNull();
  });

  it('req 4.2 — a username-only snapshot (DefaultSnapshot) keeps working unchanged', async () => {
    // Act: the pre-existing caller shape (e.g. add-activity middleware)
    await prisma.activities.createByParameters({
      action: SupportedAction.ACTION_PAGE_CREATE,
      ip: TEST_IP,
      endpoint: TEST_ENDPOINT,
      user: {
        _id: new Types.ObjectId().toHexString(),
        username: 'bob',
      },
    });

    // Assert: read back — username persisted, attachment fields untouched
    const persisted = await prisma.activities.findFirst({
      where: { ip: TEST_IP, action: SupportedAction.ACTION_PAGE_CREATE },
    });
    expect(persisted).not.toBeNull();
    expect(persisted?.snapshot.username).toBe('bob');
    expect(persisted?.snapshot.originalName).toBeNull();
    expect(persisted?.snapshot.pagePath).toBeNull();
    expect(persisted?.snapshot.pageId).toBeNull();
    expect(persisted?.snapshot.fileSize).toBeNull();
  });

  it('Req 20.8 — persists the review channel of a change proposal review snapshot together with username', async () => {
    await prisma.activities.createByParameters({
      action: SupportedAction.ACTION_CHANGE_PROPOSAL_APPROVE,
      ip: TEST_IP,
      endpoint: TEST_ENDPOINT,
      user: {
        _id: new Types.ObjectId().toHexString(),
        username: 'erin',
      },
      target: new Types.ObjectId().toHexString(),
      targetModel: SupportedTargetModel.MODEL_CHANGE_PROPOSAL,
      snapshot: { reviewChannel: 'api' },
    });

    const persisted = await prisma.activities.findFirst({
      where: {
        ip: TEST_IP,
        action: SupportedAction.ACTION_CHANGE_PROPOSAL_APPROVE,
      },
    });
    expect(persisted).not.toBeNull();
    expect(persisted?.snapshot.reviewChannel).toBe('api');
    expect(persisted?.snapshot.username).toBe('erin');
  });

  it('Req 20.8/20.10 — the emit settle path keeps the operator username when the snapshot carries only the review channel', async () => {
    // The review recorders emit a snapshot holding only reviewChannel; the
    // operator name comes from the request context stashed by the middleware.
    const activityId = new Types.ObjectId().toString();

    await settleActivityRecord({
      activityId,
      shouldPersist: true,
      context: {
        ip: TEST_IP,
        endpoint: TEST_ENDPOINT,
        user: { _id: new Types.ObjectId().toHexString(), username: 'frank' },
        createdAt: new Date(),
      },
      activityParameters: {
        action: SupportedAction.ACTION_CHANGE_PROPOSAL_REVIEWER_ADD,
        target: new Types.ObjectId().toHexString(),
        targetModel: SupportedTargetModel.MODEL_CHANGE_PROPOSAL,
        snapshot: { reviewChannel: 'ai-tool' },
      },
    });

    const persisted = await prisma.activities.findUnique({
      where: { id: activityId },
    });
    expect(persisted).not.toBeNull();
    expect(persisted?.action).toBe(
      SupportedAction.ACTION_CHANGE_PROPOSAL_REVIEWER_ADD,
    );
    expect(persisted?.snapshot.reviewChannel).toBe('ai-tool');
    expect(persisted?.snapshot.username).toBe('frank');
  });

  it('records the name of the user, so that the audit log finds the row by name', async () => {
    const userId = new Types.ObjectId().toHexString();
    const byUser = { ip: TEST_IP, endpoint: TEST_ENDPOINT };

    await prisma.activities.createByParameters({
      ...byUser,
      action: SupportedAction.ACTION_VAULT_WIPE,
      user: { _id: userId, username: 'grace' },
      snapshot: { username: '' },
    });
    const found = await prisma.activities.findMany({
      where: {
        ...byUser,
        ...buildActivityListWhere({
          usernames: ['grace'],
          actions: undefined,
          startDate: undefined,
          endDate: undefined,
        }),
      },
    });
    expect(found).toEqual([
      expect.objectContaining({
        action: SupportedAction.ACTION_VAULT_WIPE,
        userId,
      }),
    ]);
  });

  it('refuses to record a bare user id, which would leave the row without a name', async () => {
    await expect(
      prisma.activities.createByParameters({
        ip: TEST_IP,
        action: SupportedAction.ACTION_PAGE_CREATE,
        // @ts-expect-error -- an untyped caller can still pass it
        user: new Types.ObjectId().toHexString(),
      }),
    ).rejects.toThrow();

    expect(await prisma.activities.count({ where: { ip: TEST_IP } })).toBe(0);
  });

  it("req 4.2 — a snapshot-less call still creates the activity; username stays unset (no '' placeholder)", async () => {
    // Act: user-less/system paths pass no snapshot at all
    await prisma.activities.createByParameters({
      action: SupportedAction.ACTION_USER_LOGOUT,
      ip: TEST_IP,
      endpoint: TEST_ENDPOINT,
    });

    // Assert: read back — the record exists with a generated snapshot._id.
    // username must be unset (null on read), NOT the semantically wrong ''
    // the migration-era code stored: schema.prisma made username optional
    // precisely to allow user-less paths to omit it (matches pre-migration
    // Mongoose behavior, which never defaulted username).
    const persisted = await prisma.activities.findFirst({
      where: { ip: TEST_IP, action: SupportedAction.ACTION_USER_LOGOUT },
    });
    expect(persisted).not.toBeNull();
    expect(typeof persisted?.snapshot.id).toBe('string');
    expect(persisted?.snapshot.id.length).toBeGreaterThan(0);
    expect(persisted?.snapshot.username).toBeNull();
    expect(persisted?.snapshot.originalName).toBeNull();
    expect(persisted?.snapshot.fileSize).toBeNull();
  });
});

/**
 * Integration tests — createByParameters accepts a caller-minted id
 * (activity-log record gate, spec `.kiro/specs/activity-log`).
 *
 * Contract under test (design.md "Data / 保存口 > ActivityExtension.
 * createByParameters（変更）"): the record gate mints an ObjectId in the
 * middleware and creates the row only at settle/finalizer time, so the save
 * gate must persist a row under an id the CALLER chose. Every assertion
 * reads the row back from the real DB by that id — never the return value.
 *
 *   - req 1.2: an in-scope action settles into a persisted row (created here
 *     with the pre-minted id instead of pre-created).
 *   - req 2.6: the operation context (ip / endpoint / user) and the request
 *     ARRIVAL time (`createdAt`) reach the persisted row unchanged.
 *   - req 4.1: the fail-safe finalizer holds the minted id as
 *     `res.locals.activity._id`, so a Mongoose-style `_id` key must map to
 *     `id` as well.
 *   - Backward compatibility: with no id provided, Prisma auto-generates one
 *     exactly as before (non-breaking extension — design.md Contracts).
 *
 * Requirements: 1.2, 2.6, 4.1
 * Design: Data / 保存口 > ActivityExtension.createByParameters（変更）, Data Models
 */
describe('createByParameters — caller-minted id (read back from DB)', () => {
  // Own sentinel so cleanup never interferes with the snapshot suite above.
  const MINTED_TEST_IP = '10.0.0.74';
  const MINTED_TEST_ENDPOINT = '/test/create-by-parameters/minted-id';

  beforeEach(async () => {
    await prisma.activities.deleteMany({ where: { ip: MINTED_TEST_IP } });
  });

  afterAll(async () => {
    await prisma.activities.deleteMany({ where: { ip: MINTED_TEST_IP } });
  });

  it('req 1.2/2.6 — persists the row under the pre-minted id with context and arrival-time createdAt', async () => {
    // Arrange: the middleware mints the id and stamps the arrival time;
    // creation happens later (settle), so createdAt must NOT be "now"
    const mintedId = new Types.ObjectId().toString();
    const userId = new Types.ObjectId().toHexString();
    const arrivalTime = new Date(Date.now() - 60_000);

    // Act: create through the save gate with the caller-minted id
    await prisma.activities.createByParameters({
      id: mintedId,
      action: SupportedAction.ACTION_PAGE_UPDATE,
      ip: MINTED_TEST_IP,
      endpoint: MINTED_TEST_ENDPOINT,
      user: { _id: userId, username: 'dave' },
      createdAt: arrivalTime,
    });

    // Assert: read the row back BY THE MINTED ID from the real DB
    const persisted = await prisma.activities.findUnique({
      where: { id: mintedId },
    });
    expect(persisted).not.toBeNull();
    expect(persisted?.action).toBe(SupportedAction.ACTION_PAGE_UPDATE);
    // req 2.6 — operation context is carried unchanged
    expect(persisted?.ip).toBe(MINTED_TEST_IP);
    expect(persisted?.endpoint).toBe(MINTED_TEST_ENDPOINT);
    expect(persisted?.userId).toBe(userId);
    expect(persisted?.snapshot.username).toBe('dave');
    // Issue 3 — createdAt is the caller-provided arrival time, not create time
    expect(persisted?.createdAt.getTime()).toBe(arrivalTime.getTime());
  });

  it('req 4.1 — accepts a Mongoose-style `_id` key and maps it to `id`', async () => {
    // Arrange: finalizer callers hold the minted id as res.locals.activity._id
    const mintedId = new Types.ObjectId().toString();

    // Act
    await prisma.activities.createByParameters({
      _id: mintedId,
      action: SupportedAction.ACTION_UNSETTLED,
      ip: MINTED_TEST_IP,
      endpoint: MINTED_TEST_ENDPOINT,
      user: { _id: new Types.ObjectId().toHexString(), username: 'dave' },
    });

    // Assert: the row exists under the minted id (mapped from `_id`)
    const persisted = await prisma.activities.findUnique({
      where: { id: mintedId },
    });
    expect(persisted).not.toBeNull();
    expect(persisted?.action).toBe(SupportedAction.ACTION_UNSETTLED);
  });

  it('backward compat — auto-generates an id when none is provided', async () => {
    // Act: the pre-existing caller shape (no id at all)
    await prisma.activities.createByParameters({
      action: SupportedAction.ACTION_PAGE_LIKE,
      ip: MINTED_TEST_IP,
      endpoint: MINTED_TEST_ENDPOINT,
      user: { _id: new Types.ObjectId().toHexString(), username: 'dave' },
    });

    // Assert: read back — a valid ObjectId was assigned by the DB layer
    const persisted = await prisma.activities.findFirst({
      where: { ip: MINTED_TEST_IP, action: SupportedAction.ACTION_PAGE_LIKE },
    });
    expect(persisted).not.toBeNull();
    expect(persisted?.id).toMatch(/^[0-9a-f]{24}$/);
  });
});
