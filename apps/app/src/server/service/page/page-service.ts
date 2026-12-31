import type { EventEmitter } from 'node:events';
import type {
  HasObjectId,
  IGrantedGroup,
  IPage,
  IPageInfoBasic,
  IUser,
  IUserHasId,
  PageGrant,
} from '@growi/core/dist/interfaces';
import type { Cursor, HydratedDocument, Types } from 'mongoose';

import type { ExternalUserGroupDocument } from '~/features/external-user-group/server/models/external-user-group';
import type { SupportedActionType } from '~/interfaces/activity';
import type {
  IOptionsForCreate,
  IOptionsForInAppNotificationSuppression,
  IOptionsForUpdate,
} from '~/interfaces/page';
import type { PopulatedGrantedGroup } from '~/interfaces/page-grant';
import type { PageActionOnGroupDelete } from '~/interfaces/user-group';
import type { CurrentPageYjsData } from '~/interfaces/yjs';
import type { ObjectIdLike } from '~/server/interfaces/mongoose-utils';
import type { PageDocument } from '~/server/models/page';
import type { PageOperationDocument } from '~/server/models/page-operation';
import type { UserGroupDocument } from '~/server/models/user-group';
import type { ActivityActor } from '~/server/service/attachment/attachment-removal-snapshot';

import type { DuplicateDeps, DuplicatedPage } from './duplicate';

export type DeletionOptions = {
  isCompletely: boolean;
  isRecursively: boolean;
};

export type DeletionVerdict =
  | 'permitted'
  | 'forbidden'
  | 'protected_user_homepage';

export type EmptyTrashResult =
  | { isForbidden: true }
  | {
      isForbidden: false;
      isAllDeletable: boolean;
      deletablePages: PageDocument[];
      nDeletedNonEmptyPages: number;
    };

export interface IPageService {
  // Page event emitter
  pageEvent: EventEmitter;

  create(
    path: string,
    body: string,
    user: HasObjectId,
    options: IOptionsForCreate,
  ): Promise<HydratedDocument<PageDocument>>;
  forceCreateBySystem(
    path: string,
    body: string,
    options: IOptionsForCreate,
  ): Promise<PageDocument>;
  updatePage(
    pageData: HydratedDocument<PageDocument>,
    body: string | null,
    previousBody: string | null,
    user: IUser,
    options: IOptionsForUpdate,
  ): Promise<HydratedDocument<PageDocument>>;
  updateDescendantCountOfAncestors: (
    pageId: ObjectIdLike,
    inc: number,
    shouldIncludeTarget: boolean,
  ) => Promise<void>;
  updateGrant(
    page: HydratedDocument<PageDocument>,
    user: IUserHasId,
    grantData: { grant: PageGrant; userRelatedGrantedGroups: IGrantedGroup[] },
  ): Promise<PageDocument>;
  deleteCompletelyOperation: (
    pageIds: ObjectIdLike[],
    pagePaths: string[],
    // Required (nullable) so that a new caller cannot silently omit the
    // operator; null explicitly marks a system operation without one.
    actor: ActivityActor | null,
  ) => Promise<void>;
  getEventEmitter: () => EventEmitter;
  deleteMultipleCompletely: (
    pages: ObjectIdLike[],
    user: IUser | undefined,
  ) => Promise<void>;
  resumeRenameSubOperation(
    renamedPage: PageDocument,
    pageOp: PageOperationDocument,
    activity?,
  ): Promise<void>;
  handlePrivatePagesForGroupsToDelete(
    groupsToDelete: UserGroupDocument[] | ExternalUserGroupDocument[],
    action: PageActionOnGroupDelete,
    transferToUserGroup: IGrantedGroup | undefined,
    user: IUser,
  ): Promise<void>;
  shortBodiesMapByPageIds(
    pageIds?: Types.ObjectId[],
    user?,
  ): Promise<Record<string, string | null>>;
  constructBasicPageInfo(
    page: HydratedDocument<PageDocument>,
    isGuestUser?: boolean,
  ): IPageInfoBasic;
  normalizeAllPublicPages(): Promise<void>;
  canDelete(
    page: PageDocument,
    creatorId: ObjectIdLike | null,
    operator: any | null,
    isRecursively: boolean,
  ): boolean;
  canDeleteCompletely(
    page: PageDocument,
    creatorId: ObjectIdLike | null,
    operator: any | null,
    isRecursively: boolean,
    userRelatedGroups: PopulatedGrantedGroup[],
  ): boolean;
  canDeleteCompletelyAsMultiGroupGrantedPage(
    page: PageDocument,
    creatorId: ObjectIdLike | null,
    operator: any | null,
    userRelatedGroups: PopulatedGrantedGroup[],
  ): boolean;
  getYjsData(
    pageId: string,
    revisionBody?: string,
  ): Promise<CurrentPageYjsData>;
  // onBatchStart: called before each batch; throwing aborts the run with that error
  normalizeParentRecursively(
    paths: string[],
    user,
    isDuplicateOperation?: boolean,
    shouldEmitProgress?: boolean,
    onBatchStart?: () => Promise<void>,
  ): Promise<number>;
  updateDescendantCountOfSelfAndDescendants(
    path: string,
    onBatchStart?: () => Promise<void>,
  ): Promise<void>;
  updateDescendantCountOfPagesWithPaths(
    paths: string[],
    onBatchStart?: () => Promise<void>,
  ): Promise<void>;
  recountAndUpdateDescendantCountOfPages(
    pageCursor: Cursor<unknown>,
    batchSize: number,
    onBatchStart?: () => Promise<void>,
  ): Promise<void>;
  revertRecursivelyMainOperation(
    page,
    user,
    options,
    pageOpId: ObjectIdLike,
    resolvedAction: SupportedActionType,
    activityId: string,
  ): Promise<void>;
  revertDeletedPage(
    page,
    user,
    options: IOptionsForInAppNotificationSuppression,
    isRecursively: boolean,
    activityParameters?,
  );
  deleteCompletelyRecursivelyMainOperation(
    page,
    user,
    options,
    pageOpId: ObjectIdLike,
    activity?,
  ): Promise<void>;
  deleteCompletely(
    page,
    user,
    options: IOptionsForInAppNotificationSuppression,
    isRecursively: boolean,
    preventEmitting: boolean,
    activityParameters,
  );
  deleteRecursivelyMainOperation(
    page,
    user,
    pageOpId: ObjectIdLike,
    activity?,
  ): Promise<void>;
  deletePage(
    page,
    user,
    options: IOptionsForInAppNotificationSuppression,
    isRecursively: boolean,
    activityParameters,
  );
  // Deletion requested by a user: judge the deletion authority before deleting
  judgeDeletion(
    page: PageDocument,
    user: IUserHasId,
    options: DeletionOptions,
  ): Promise<DeletionVerdict>;
  filterPagesByDeletionAuthority(
    pages: PageDocument[],
    user: IUserHasId,
    options: DeletionOptions,
  ): Promise<PageDocument[]>;
  deletePagesWithAuthority(
    pages: PageDocument[],
    user: IUserHasId,
    options: DeletionOptions,
    activityParameters,
  ): Promise<PageDocument[]>;
  emptyTrash(user: IUserHasId, activityParameters): Promise<EmptyTrashResult>;
  duplicate(
    page: HydratedDocument<PageDocument>,
    newPagePath: string,
    user: IUserHasId,
    isRecursively: boolean,
    onlyDuplicateUserRelatedResources: boolean,
  ): Promise<DuplicatedPage>;
  /** The collaborators the duplicate module runs with, assembled from this service's own. */
  duplicateDeps(): DuplicateDeps;
  renameSubOperation(
    page,
    newPagePath: string,
    user,
    options,
    renamedPage,
    pageOpId: ObjectIdLike,
    activity?,
  ): Promise<void>;
  renamePage(
    page: IPage,
    newPagePath,
    user,
    options,
    activityParameters,
  ): Promise<PageDocument | null>;
  renameMainOperation(
    page,
    newPagePath: string,
    user,
    options,
    pageOpId: ObjectIdLike,
    activity?,
  ): Promise<PageDocument | null>;
  createSubOperation(
    page,
    user,
    options: IOptionsForCreate,
    pageOpId: ObjectIdLike,
  ): Promise<void>;
  updatePageSubOperation(
    page,
    user,
    exPage,
    options: IOptionsForUpdate,
    pageOpId: ObjectIdLike,
  ): Promise<void>;

  getCreatorIdForCanDelete(page: PageDocument): Promise<ObjectIdLike | null>;

  canDeleteUserHomepageByConfig(): boolean;

  isDisabledUserPage(path: string): boolean;

  isUsersHomepageOwnerAbsent(path: string): Promise<boolean>;

  // Normalize parent operations
  getParentAndFillAncestorsByUser(
    user,
    path: string,
  ): Promise<HydratedDocument<PageDocument>>;
  normalizeParentRecursivelyByPages(pages, user): Promise<void>;
  normalizeParentByPageIds(pageIds: ObjectIdLike[], user): Promise<void>;
  normalizeParentByPath(path: string, user): Promise<void>;
  normalizeParentRecursivelyMainOperation(
    page,
    user,
    pageOpId: ObjectIdLike,
  ): Promise<number>;
}
