import type { IUserHasId } from '@growi/core';
import { getIdStringForRef } from '@growi/core';
import mongoose from 'mongoose';

import type { PageDocument, PageModel } from '~/server/models/page';
import { findUserPageWriteRefusal } from '~/server/service/page/user-page-write-guard';
import { prisma } from '~/utils/prisma';

import {
  type CreatableOperationType,
  MAX_TOTAL_BODY_BYTES,
  type PageRef,
  type RawFullEditInput,
  type RawOperationInput,
  type ResolvedOperationInput,
  type StringEdit,
} from '../../../interfaces';
import {
  type AssembleRejection,
  assembleEditBody,
  normalizeLineEndings,
} from './assemble-edit-body';
import {
  type GroupRejection,
  groupOperations,
  pageRefKey,
} from './group-operations';

// A full edit of a page that is no longer at the revision the edit is based on
type BaseRevisionChanged = {
  readonly code: 'base-revision-changed';
  readonly operationIndex: number;
};

type EditFailed = Extract<AssembleRejection, { code: 'edit-failed' }> & {
  readonly operationIndex: number;
};

type BodyTooLarge = Extract<AssembleRejection, { code: 'body-too-large' }>;

type ResolveRejectionBase =
  | GroupRejection
  // a missing page, a page the requester cannot view and a disabled user page share this one shape
  | { readonly code: 'target-unavailable'; readonly operationIndex: number }
  | {
      readonly code: 'operation-type-disabled';
      readonly operationIndex: number;
    }
  // a full edit and another edit of the same page; operationIndex is the later one
  | { readonly code: 'conflicting-edits'; readonly operationIndex: number }
  | BaseRevisionChanged
  | EditFailed
  | BodyTooLarge;

export type ResolveOperationInputsResult<
  TBodyRejection extends { readonly code: string },
> =
  | {
      readonly ok: true;
      readonly operations: readonly ResolvedOperationInput[];
      // sourceIndexes[i] is the index, in the input list, of the first operation behind operations[i]
      readonly sourceIndexes: readonly number[];
    }
  | {
      readonly ok: false;
      // operationIndex is an index in the input list
      readonly rejection:
        | ResolveRejectionBase
        | (TBodyRejection & { readonly operationIndex: number });
    };

type ViewablePage = {
  readonly id: string;
  readonly path: string;
  readonly revisionId: string | null;
};

// Where each edit of a merged group came from, so a failing edit is reported against the caller's own operation
type EditSource = {
  readonly edit: StringEdit;
  readonly operationIndex: number;
  readonly editIndex: number;
};

type EditSlot =
  | {
      readonly kind: 'string-edits';
      readonly page: ViewablePage;
      readonly edits: EditSource[];
      readonly source: number;
    }
  | {
      readonly kind: 'full-edit';
      readonly page: ViewablePage;
      readonly op: RawFullEditInput;
      readonly source: number;
    };

type Slot =
  | {
      readonly kind: 'create';
      readonly op: Extract<RawOperationInput, { type: 'create' }>;
      readonly source: number;
    }
  | {
      readonly kind: 'move';
      readonly page: ViewablePage;
      readonly toPath: string;
      readonly source: number;
    }
  | EditSlot;

const reject = <TRejection>(rejection: TRejection) =>
  ({ ok: false, rejection }) as const;

const findViewablePage = async (
  ref: PageRef,
  requester: IUserHasId,
): Promise<ViewablePage | null> => {
  const Page = mongoose.model<PageDocument, PageModel>('Page');
  let page: Awaited<ReturnType<PageModel['findByIdAndViewer']>>;
  if ('pageId' in ref) {
    // a malformed id would throw a CastError; it names no page, so it is not found
    if (!mongoose.isValidObjectId(ref.pageId)) return null;
    page = await Page.findByIdAndViewer(ref.pageId, requester);
  } else {
    page = await Page.findByPathAndViewer(ref.path, requester, null, true);
  }
  if (page == null) return null;
  // A user page disabled by the admin is unavailable here too
  if ((await findUserPageWriteRefusal({ existingPath: page.path })) != null) {
    return null;
  }
  return {
    id: page._id.toString(),
    path: page.path,
    revisionId: page.revision == null ? null : getIdStringForRef(page.revision),
  };
};

const loadRevisionBody = async (revisionId: string): Promise<string | null> => {
  const revision = await prisma.revisions.findUnique({
    where: { id: revisionId },
    select: { body: true },
  });
  return revision?.body ?? null;
};

const assembleSlotBody = (
  slot: EditSlot,
  baseBody: string,
  maxBytes: number,
):
  | { readonly ok: true; readonly body: string }
  | {
      readonly ok: false;
      readonly rejection: BaseRevisionChanged | EditFailed | BodyTooLarge;
    } => {
  if (slot.kind === 'full-edit') {
    return slot.op.baseRevisionId === slot.page.revisionId
      ? { ok: true, body: slot.op.body }
      : reject({ code: 'base-revision-changed', operationIndex: slot.source });
  }
  const assembled = assembleEditBody(
    baseBody,
    slot.edits.map((source) => source.edit),
    maxBytes,
  );
  if (assembled.ok) return assembled;
  const { rejection } = assembled;
  if (rejection.code === 'body-too-large') return reject(rejection);
  const source = slot.edits[rejection.failure.editIndex];
  return reject({
    ...rejection,
    operationIndex: source.operationIndex,
    failure: { ...rejection.failure, editIndex: source.editIndex },
  });
};

const bodyBytesOf = (op: ResolvedOperationInput): number =>
  op.type === 'move' ? 0 : Buffer.byteLength(op.body, 'utf8');

export const resolveOperationInputs = async <
  TBodyRejection extends { readonly code: string } = never,
>(input: {
  readonly operations: readonly RawOperationInput[];
  readonly requester: IUserHasId;
  readonly enabledOperationTypes: ReadonlySet<CreatableOperationType>;
  // An entry's own check on each assembled body; both bodies have LF line endings
  readonly checkAssembledBody?: (body: {
    readonly base: string;
    readonly result: string;
  }) => TBodyRejection | null;
}): Promise<ResolveOperationInputsResult<TBodyRejection>> => {
  const { operations, requester, enabledOperationTypes, checkAssembledBody } =
    input;

  const combination = groupOperations(operations);
  if (!combination.ok) return combination;

  const disabledIndex = operations.findIndex(
    (op) => !enabledOperationTypes.has(op.type),
  );
  if (disabledIndex !== -1) {
    return reject({
      code: 'operation-type-disabled',
      operationIndex: disabledIndex,
    });
  }

  const refsByKey = new Map<string, PageRef>();
  for (const op of operations) {
    if (op.type !== 'create') refsByKey.set(pageRefKey(op.target), op.target);
  }
  const pageByKey = new Map(
    await Promise.all(
      [...refsByKey].map(
        async ([key, ref]) =>
          [key, await findViewablePage(ref, requester)] as const,
      ),
    ),
  );

  const slots: Slot[] = [];
  const editSlotByPageId = new Map<string, EditSlot>();
  let conflictIndex: number | null = null;
  for (const [operationIndex, op] of operations.entries()) {
    if (op.type === 'create') {
      slots.push({ kind: 'create', op, source: operationIndex });
      continue;
    }
    const page = pageByKey.get(pageRefKey(op.target));
    if (page == null) {
      return reject({ code: 'target-unavailable', operationIndex });
    }
    if (op.type === 'move') {
      slots.push({
        kind: 'move',
        page,
        toPath: op.toPath,
        source: operationIndex,
      });
      continue;
    }
    const slot: EditSlot =
      op.edits != null
        ? {
            kind: 'string-edits',
            page,
            edits: op.edits.map((edit, editIndex) => ({
              edit,
              operationIndex,
              editIndex,
            })),
            source: operationIndex,
          }
        : { kind: 'full-edit', page, op, source: operationIndex };
    const existing = editSlotByPageId.get(page.id);
    if (existing == null) {
      editSlotByPageId.set(page.id, slot);
      slots.push(slot);
    } else if (
      existing.kind === 'string-edits' &&
      slot.kind === 'string-edits'
    ) {
      existing.edits.push(...slot.edits);
    } else {
      conflictIndex ??= operationIndex;
    }
  }
  // Reported only now, because an unavailable page anywhere in the list comes first
  if (conflictIndex != null) {
    return reject({ code: 'conflicting-edits', operationIndex: conflictIndex });
  }

  const baseBodies = await Promise.all(
    slots.map((slot) =>
      slot.kind !== 'create' &&
      slot.kind !== 'move' &&
      slot.page.revisionId != null
        ? loadRevisionBody(slot.page.revisionId)
        : null,
    ),
  );

  const resolved: ResolvedOperationInput[] = [];
  let remainingBytes = MAX_TOTAL_BODY_BYTES;
  const addResolved = (op: ResolvedOperationInput) => {
    resolved.push(op);
    remainingBytes -= bodyBytesOf(op);
  };
  for (const [i, slot] of slots.entries()) {
    if (slot.kind === 'create') {
      addResolved(slot.op);
      continue;
    }
    if (slot.kind === 'move') {
      addResolved({
        type: 'move',
        page: { id: slot.page.id, path: slot.page.path },
        toPath: slot.toPath,
      });
      continue;
    }
    const baseBody = baseBodies[i];
    const { revisionId } = slot.page;
    if (baseBody == null || revisionId == null) {
      return reject({
        code: 'target-unavailable',
        operationIndex: slot.source,
      });
    }
    const assembled = assembleSlotBody(slot, baseBody, remainingBytes);
    if (!assembled.ok) return assembled;
    const bodyRejection = checkAssembledBody?.({
      base: normalizeLineEndings(baseBody),
      result: normalizeLineEndings(assembled.body),
    });
    if (bodyRejection != null) {
      return reject({ ...bodyRejection, operationIndex: slot.source });
    }
    addResolved({
      type: 'edit',
      page: { id: slot.page.id, path: slot.page.path },
      baseRevisionId: revisionId,
      body: assembled.body,
    });
  }

  if (remainingBytes < 0) {
    return reject({ code: 'body-too-large' });
  }

  return {
    ok: true,
    operations: resolved,
    sourceIndexes: slots.map((slot) => slot.source),
  };
};
