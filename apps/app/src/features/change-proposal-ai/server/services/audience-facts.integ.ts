import { GroupType, PageGrant } from '@growi/core';
import mongoose from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import type { ResolvedOperationInput as ResolvedOperation } from '~/features/change-proposal/interfaces';
import ExternalUserGroup from '~/features/external-user-group/server/models/external-user-group';
import type { PageDocument, PageModel } from '~/server/models/page';
import UserGroup from '~/server/models/user-group';

import {
  findNarrowerReadsPerTarget,
  loadInheritedAudience,
  loadPageAudiences,
} from './audience-facts';
import type { ReadEntry } from './read-ledger';

const PREFIX = '/cp-ai-audience-facts-integ';
const GROUP_PREFIX = 'cpAiAudienceFacts';

const newObjectId = (): string => new mongoose.Types.ObjectId().toString();

describe('AudienceFacts', () => {
  let Page: PageModel;
  const requesterId = newObjectId();
  const otherUserId = newObjectId();
  let seq = 0;

  // parentGroup > childGroup, externalParent > externalChild
  const groups = {
    parent: '',
    child: '',
    unrelated: '',
    externalParent: '',
    externalChild: '',
  };

  type PageGrantFields = {
    readonly grant: number;
    readonly grantedUsers?: readonly string[];
    readonly grantedGroups?: readonly { item: string; type: string }[];
  };

  const createPage = async (
    fields: PageGrantFields,
    path?: string,
    isEmpty = false,
  ): Promise<string> => {
    seq += 1;
    const page = await Page.create({
      path: path ?? `${PREFIX}/page-${seq}`,
      isEmpty,
      ...fields,
    });
    return page._id.toString();
  };

  const PUBLIC = { grant: PageGrant.GRANT_PUBLIC };
  const LINK = { grant: PageGrant.GRANT_RESTRICTED };
  const ownerOf = (userId: string) => ({
    grant: PageGrant.GRANT_OWNER,
    grantedUsers: [userId],
  });
  const groupOf = (
    ...items: readonly { item: string; type: string }[]
  ): PageGrantFields => ({
    grant: PageGrant.GRANT_USER_GROUP,
    grantedGroups: items,
  });
  const userGroup = (id: string) => ({ item: id, type: GroupType.userGroup });
  const externalGroup = (id: string) => ({
    item: id,
    type: GroupType.externalUserGroup,
  });

  const read = (pageId: string): ReadEntry => ({
    pageId,
    path: `${PREFIX}/read`,
    via: 'content',
  });
  const editOf = (id: string): ResolvedOperation => ({
    type: 'edit',
    page: { id, path: `${PREFIX}/edit` },
    baseRevisionId: newObjectId(),
    body: 'body',
  });
  const moveOf = (id: string): ResolvedOperation => ({
    type: 'move',
    page: { id, path: `${PREFIX}/move` },
    toPath: `${PREFIX}/moved-${id}`,
  });
  const createOf = (path: string): ResolvedOperation => ({
    type: 'create',
    path,
    body: 'body',
  });

  beforeAll(async () => {
    await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    if ((await Page.findOne({ path: '/' })) == null) {
      await Page.create({ path: '/', grant: PageGrant.GRANT_PUBLIC });
    }
    const parent = await UserGroup.create({ name: `${GROUP_PREFIX}Parent` });
    const child = await UserGroup.create({
      name: `${GROUP_PREFIX}Child`,
      parent: parent._id,
    });
    const unrelated = await UserGroup.create({
      name: `${GROUP_PREFIX}Unrelated`,
    });
    const externalParent = await ExternalUserGroup.create({
      name: `${GROUP_PREFIX}ExternalParent`,
      externalId: `${GROUP_PREFIX}-external-parent`,
      provider: 'ldap',
    });
    const externalChild = await ExternalUserGroup.create({
      name: `${GROUP_PREFIX}ExternalChild`,
      externalId: `${GROUP_PREFIX}-external-child`,
      provider: 'ldap',
      parent: externalParent._id,
    });
    groups.parent = parent._id.toString();
    groups.child = child._id.toString();
    groups.unrelated = unrelated._id.toString();
    groups.externalParent = externalParent._id.toString();
    groups.externalChild = externalChild._id.toString();
  });

  afterAll(async () => {
    await Page.deleteMany({ path: new RegExp(`^${PREFIX}`) });
    await UserGroup.deleteMany({ name: new RegExp(`^${GROUP_PREFIX}`) });
    await ExternalUserGroup.deleteMany({
      name: new RegExp(`^${GROUP_PREFIX}`),
    });
  });

  describe('loadPageAudiences', () => {
    it('maps each grant of an existing page to its audience', async () => {
      const publicId = await createPage(PUBLIC);
      const linkId = await createPage(LINK);
      const ownerId = await createPage(ownerOf(requesterId));
      const specifiedId = await createPage({
        grant: PageGrant.GRANT_SPECIFIED,
        grantedUsers: [requesterId, otherUserId],
      });

      const audiences = await loadPageAudiences([
        publicId,
        linkId,
        ownerId,
        specifiedId,
      ]);

      expect(audiences.get(publicId)).toEqual({
        kind: 'public',
        pageId: publicId,
      });
      expect(audiences.get(linkId)).toEqual({
        kind: 'link-only',
        pageId: linkId,
      });
      expect(audiences.get(ownerId)).toEqual({
        kind: 'users',
        pageId: ownerId,
        userIds: [requesterId],
      });
      expect(audiences.get(specifiedId)).toEqual({
        kind: 'users',
        pageId: specifiedId,
        userIds: [requesterId, otherUserId],
      });
    });

    it('adds descendant groups of user groups and external user groups', async () => {
      const pageId = await createPage(
        groupOf(userGroup(groups.parent), externalGroup(groups.externalParent)),
      );

      const audience = (await loadPageAudiences([pageId])).get(pageId);

      expect(audience?.kind).toBe('groups');
      if (audience?.kind !== 'groups') return;
      expect(audience.groupIds).toEqual([groups.parent, groups.externalParent]);
      expect([...audience.applicableGroupIds].sort()).toEqual(
        [
          groups.parent,
          groups.child,
          groups.externalParent,
          groups.externalChild,
        ].sort(),
      );
    });

    it('treats a missing page, an invalid id and a page granted to a deleted group as unknown', async () => {
      const missingId = newObjectId();
      const deletedGroupPageId = await createPage(
        groupOf(userGroup(newObjectId())),
      );
      const publicId = await createPage(PUBLIC);

      const audiences = await loadPageAudiences([
        missingId,
        'not-an-object-id',
        deletedGroupPageId,
        publicId,
      ]);

      expect(audiences.get(missingId)).toEqual({
        kind: 'unknown',
        pageId: missingId,
      });
      expect(audiences.get('not-an-object-id')).toEqual({
        kind: 'unknown',
        pageId: 'not-an-object-id',
      });
      expect(audiences.get(deletedGroupPageId)).toEqual({
        kind: 'unknown',
        pageId: deletedGroupPageId,
      });
      expect(audiences.get(publicId)?.kind).toBe('public');
    });
  });

  describe('loadInheritedAudience', () => {
    it('reads the nearest non-empty ancestor, skipping empty pages', async () => {
      const base = `${PREFIX}/inherit-${newObjectId()}`;
      await createPage(groupOf(userGroup(groups.child)), base);
      await createPage(PUBLIC, `${base}/empty`, true);

      const audience = await loadInheritedAudience(`${base}/empty/new`);

      expect(audience).toEqual({
        kind: 'groups',
        pageId: null,
        groupIds: [groups.child],
        applicableGroupIds: [groups.child],
      });
    });

    it('treats an inherited "anyone with the link" grant as unknown', async () => {
      const base = `${PREFIX}/inherit-link-${newObjectId()}`;
      await createPage(LINK, base);

      expect(await loadInheritedAudience(`${base}/new`)).toEqual({
        kind: 'unknown',
        pageId: null,
      });
    });
  });

  describe('findNarrowerReadsPerTarget', () => {
    it('lists, per write target and in target order, the read pages whose audience is narrower', async () => {
      const publicRead = await createPage(PUBLIC);
      const linkRead = await createPage(LINK);
      const childGroupRead = await createPage(groupOf(userGroup(groups.child)));
      const parentGroupRead = await createPage(
        groupOf(userGroup(groups.parent)),
      );
      const missingRead = newObjectId();

      const publicTarget = await createPage(PUBLIC);
      const ownTarget = await createPage(ownerOf(requesterId));
      const childGroupTarget = await createPage(
        groupOf(userGroup(groups.child)),
      );
      const createBase = `${PREFIX}/create-${newObjectId()}`;
      await createPage(groupOf(userGroup(groups.child)), createBase);

      const result = await findNarrowerReadsPerTarget({
        targets: [
          editOf(publicTarget),
          editOf(ownTarget),
          moveOf(childGroupTarget),
          createOf(`${createBase}/new`),
          editOf(linkRead),
        ],
        reads: [
          read(publicRead),
          read(linkRead),
          read(linkRead),
          read(childGroupRead),
          read(parentGroupRead),
          read(missingRead),
        ],
        requesterId,
      });

      expect(result).toEqual([
        // public target: everything not public is narrower, duplicates once
        [linkRead, childGroupRead, parentGroupRead, missingRead],
        // a page only the requester can view has no narrower read (5.4)
        [],
        // child-group target fits in the child group and in the parent's descendants
        [linkRead, missingRead],
        // a create inherits the child group from its ancestor
        [linkRead, missingRead],
        // a link-only page is not narrower than itself (5.5)
        [childGroupRead, parentGroupRead, missingRead],
      ]);
    });

    it('treats every read as narrower when the write target no longer exists', async () => {
      const publicRead = await createPage(PUBLIC);

      const result = await findNarrowerReadsPerTarget({
        targets: [editOf(newObjectId())],
        reads: [read(publicRead)],
        requesterId,
      });

      expect(result).toEqual([[publicRead]]);
    });

    it('returns an empty list per target when nothing was read', async () => {
      const result = await findNarrowerReadsPerTarget({
        targets: [editOf(newObjectId()), createOf(`${PREFIX}/nothing`)],
        reads: [],
        requesterId,
      });

      expect(result).toEqual([[], []]);
    });
  });
});
