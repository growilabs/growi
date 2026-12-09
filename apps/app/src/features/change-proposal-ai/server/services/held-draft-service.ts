import type { IUserHasId } from '@growi/core';

import type { ApplyTrigger } from '~/features/change-proposal/interfaces';
import type {
  ChangeProposalService,
  ServiceError,
} from '~/features/change-proposal/server';
import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

import type {
  ConfirmDraftRequest,
  ConfirmDraftResult,
  HeldDraftView,
} from '../../interfaces';
import { CONFIRM_LEASE_MS } from '../models/change-proposal-ai-record';
import type {
  ChangeProposalAiRecordDocument,
  DraftOperation,
  ResolvedOperation,
} from '../models/types';
import { findNarrowerReadsPerTarget } from './audience-facts';
import { toCoreInput } from './propose-changes';

const logger = loggerFactory(
  'growi:features:change-proposal-ai:services:held-draft-service',
);

export type DraftError =
  // missing, or not the requester's — one shape
  | { readonly code: 'not-found' }
  | { readonly code: 'not-held' }
  | { readonly code: 'acknowledgement-required' }
  | {
      readonly code: 'needs-reconfirmation';
      readonly narrowerReadPages: readonly {
        readonly pageId: string;
        readonly path: string;
      }[];
    }
  // unknown or repeated key, placement on a non-create or unselected operation, empty selection
  | { readonly code: 'invalid-selection' }
  | {
      readonly code: 'core-rejected';
      readonly error: ServiceError;
      readonly operationKey?: string;
    };

type DraftResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: DraftError };

export type ConfirmDraftMeta = {
  readonly ip?: string;
  readonly endpoint?: string;
  readonly trigger: ApplyTrigger;
};

export type HeldDraftService = {
  getDraft(
    draftId: string,
    viewer: IUserHasId,
  ): Promise<DraftResult<HeldDraftView>>;
  confirmDraft(
    draftId: string,
    viewer: IUserHasId,
    request: ConfirmDraftRequest,
    meta: ConfirmDraftMeta,
  ): Promise<DraftResult<ConfirmDraftResult>>;
  cancelDraft(
    draftId: string,
    viewer: IUserHasId,
  ): Promise<
    { readonly ok: true } | { readonly ok: false; readonly error: DraftError }
  >;
};

const fail = (error: DraftError) => ({ ok: false, error }) as const;

// The draft was read before the write, so a failed state write means it moved on or vanished.
const stateError = async (
  draftId: string,
  requesterId: string,
): Promise<DraftError> =>
  (await prisma.changeproposalairecords.findDraftForRequester(
    draftId,
    requesterId,
  )) == null
    ? { code: 'not-found' }
    : { code: 'not-held' };

// A draft about to expire is refused too: the TTL index could remove it while core is
// creating the proposal, losing the AI record (requirement 10.1).
const isConfirmable = (
  draft: ChangeProposalAiRecordDocument,
  now: Date,
): boolean => {
  if (
    draft.expiresAt == null ||
    draft.expiresAt.getTime() <= now.getTime() + CONFIRM_LEASE_MS
  ) {
    return false;
  }
  if (draft.state === 'held') {
    return true;
  }
  return (
    draft.state === 'proposing' &&
    draft.confirmLeaseUntil != null &&
    draft.confirmLeaseUntil.getTime() < now.getTime()
  );
};

const joinPath = (parentPath: string, name: string): string =>
  `${parentPath.replace(/\/+$/, '')}/${name}`;

const lastSegment = (path: string): string =>
  path.slice(path.lastIndexOf('/') + 1);

// Selected operations in draft order, with re-placed creates moved under their new parent
const selectOperations = (
  draft: ChangeProposalAiRecordDocument,
  request: ConfirmDraftRequest,
): readonly DraftOperation[] | null => {
  const operations = draft.operations ?? [];
  const selected = new Set(request.includeOperationKeys);
  if (
    selected.size === 0 ||
    selected.size !== request.includeOperationKeys.length ||
    [...selected].some((key) => !operations.some((op) => op.key === key))
  ) {
    return null;
  }
  const placements = new Map<string, string>();
  for (const { operationKey, parentPath } of request.placements ?? []) {
    const op = operations.find((o) => o.key === operationKey);
    if (
      op?.type !== 'create' ||
      !selected.has(operationKey) ||
      placements.has(operationKey)
    ) {
      return null;
    }
    placements.set(operationKey, parentPath);
  }
  return operations
    .filter((op) => selected.has(op.key))
    .map((op) => {
      const parentPath = placements.get(op.key);
      return op.type === 'create' && parentPath != null
        ? { ...op, path: joinPath(parentPath, lastSegment(op.path)) }
        : op;
    });
};

// core numbers operations in the list it received; the screen names them by draft key
const operationIndexOf = (error: ServiceError): number | undefined => {
  switch (error.code) {
    case 'target-unavailable':
    case 'base-revision-mismatch':
      return error.index;
    case 'input-rejected':
      // invalid-reviewer's index points into reviewers, which are never passed
      return 'index' in error.rejection &&
        error.rejection.code !== 'invalid-reviewer'
        ? error.rejection.index
        : undefined;
    default:
      return undefined;
  }
};

// Not returned by a creation without reviewers (design.md「core の誤りの対応表」)
const UNEXPECTED_CORE_ERRORS: ReadonlySet<ServiceError['code']> = new Set([
  'not-found',
  'not-open',
  'reviewers-disabled',
  'reviewer-not-found',
]);

const shownNarrowerIds = (operations: readonly DraftOperation[]): Set<string> =>
  new Set(operations.flatMap((op) => op.narrowerReadPageIds));

const toNarrowerReadPages = (
  draft: ChangeProposalAiRecordDocument,
  ids: ReadonlySet<string>,
): { readonly pageId: string; readonly path: string }[] =>
  draft.readPages
    .filter((page) => ids.has(page.pageId))
    .map(({ pageId, path }) => ({ pageId, path }));

type OperationView = HeldDraftView['operations'][number];

const toOperationView = (op: DraftOperation): OperationView => {
  const common = {
    key: op.key,
    type: op.type,
    isAiSuggestion: op.isAiSuggestion,
    // Exact for a create; for a move the stored flag also covers the source page.
    // Only creates can be re-placed, so the approximation does not reach a choice.
    isPlacementSpecified: op.type === 'edit' || !op.isAiSuggestion,
  };
  switch (op.type) {
    case 'edit':
      return {
        ...common,
        page: op.page,
        baseRevisionId: op.baseRevisionId,
        proposedBody: op.body,
      };
    case 'create':
      return { ...common, path: op.path, proposedBody: op.body };
    case 'move':
      return { ...common, page: op.page, toPath: op.toPath };
  }
};

const toView = (draft: ChangeProposalAiRecordDocument): HeldDraftView => {
  const operations = draft.operations ?? [];
  return {
    id: draft._id,
    state: draft.state,
    ...(draft.proposalId == null ? {} : { proposalId: draft.proposalId }),
    summary: draft.summary,
    reasons: draft.holdReasons ?? [],
    operations: operations.map(toOperationView),
    narrowerReadPages: toNarrowerReadPages(draft, shownNarrowerIds(operations)),
    ...(draft.expiresAt == null
      ? {}
      : { expiresAt: draft.expiresAt.toISOString() }),
  };
};

export const createHeldDraftService = (deps: {
  readonly coreService: ChangeProposalService;
}): HeldDraftService => {
  const { coreService } = deps;

  // Keys of the created proposal's operations at the positions of the selected AI suggestions
  const readCoreSuggestionKeys = async (
    proposalId: string,
    viewer: IUserHasId,
    selected: readonly DraftOperation[],
  ): Promise<readonly string[]> => {
    if (!selected.some((op) => op.isAiSuggestion)) {
      return [];
    }
    const view = await coreService
      .getForViewer(proposalId, viewer)
      .catch((err) => {
        logger.error(`Failed to read back proposal ${proposalId}`, err);
        return null;
      });
    if (view == null || !view.ok) {
      if (view != null) {
        logger.error(
          `Failed to read back proposal ${proposalId}: ${view.error.code}`,
        );
      }
      return [];
    }
    return view.value.operations.flatMap((op) =>
      op.index != null && selected[op.index]?.isAiSuggestion ? [op.key] : [],
    );
  };

  // Runs while this request holds the proposing lease
  const confirmLeased = async (args: {
    readonly draft: ChangeProposalAiRecordDocument;
    readonly selected: readonly DraftOperation[];
    readonly viewer: IUserHasId;
    readonly request: ConfirmDraftRequest;
    readonly meta: ConfirmDraftMeta;
  }): Promise<DraftResult<ConfirmDraftResult>> => {
    const { draft, selected, viewer, request, meta } = args;
    const requesterId = viewer._id.toString();
    const targets: readonly ResolvedOperation[] = selected;
    const narrowerPerOperation = await findNarrowerReadsPerTarget({
      targets,
      // Only the page ids are compared; the reads are the snapshot the draft was built from
      reads: draft.readPages.map((page) => ({ ...page, via: 'content' })),
      requesterId,
    });
    const fresh = new Set(narrowerPerOperation.flat());
    // Against the request's list, not the stored one (design.md「保留中の案を進める流れ」)
    const acknowledged = new Set(request.acknowledgedNarrowerReads?.pageIds);

    if ([...fresh].some((id) => !acknowledged.has(id))) {
      const freshByKey = new Map(
        selected.map((op, i) => [op.key, narrowerPerOperation[i]]),
      );
      const updated = (draft.operations ?? []).map((op) => ({
        ...op,
        narrowerReadPageIds: freshByKey.get(op.key) ?? op.narrowerReadPageIds,
      }));
      await prisma.changeproposalairecords.returnToHeld(draft._id);
      const saved = await prisma.changeproposalairecords.saveNarrowerReads(
        draft._id,
        requesterId,
        updated,
      );
      if (!saved) {
        return fail(await stateError(draft._id, requesterId));
      }
      return fail({
        code: 'needs-reconfirmation',
        narrowerReadPages: toNarrowerReadPages(
          draft,
          shownNarrowerIds(updated),
        ),
      });
    }
    // Reads that were not recorded count as narrower (requirement 5.6)
    if (
      request.acknowledgedNarrowerReads == null &&
      (draft.holdReasons ?? []).includes('read-record-incomplete')
    ) {
      await prisma.changeproposalairecords.returnToHeld(draft._id);
      return fail({ code: 'acknowledgement-required' });
    }

    const created = await coreService.createProposal({
      requester: viewer,
      entry: 'ai-chat',
      modelLabel: draft.modelLabel,
      operations: selected.map(toCoreInput),
      request: { ip: meta.ip, endpoint: meta.endpoint },
      trigger: meta.trigger,
      ...(draft.basedOn == null ? {} : { basedOn: draft.basedOn }),
    });
    if (!created.ok) {
      await prisma.changeproposalairecords.returnToHeld(draft._id);
      const { error } = created;
      if (UNEXPECTED_CORE_ERRORS.has(error.code)) {
        logger.error(
          `core returned an unexpected error ${error.code} on confirming draft ${draft._id} in thread ${draft.threadId}`,
        );
      }
      const index = operationIndexOf(error);
      const operationKey = index == null ? undefined : selected[index]?.key;
      return fail({
        code: 'core-rejected',
        error,
        ...(operationKey == null ? {} : { operationKey }),
      });
    }

    const { proposalId } = created.value;
    const aiSuggestedKeys = await readCoreSuggestionKeys(
      proposalId,
      viewer,
      selected,
    );
    // The proposal exists now: never throw past this point, or the caller would put the
    // draft back to held and a second confirm would create a second proposal.
    // completeConfirm logs a lost lease itself.
    try {
      await prisma.changeproposalairecords.completeConfirm(
        draft._id,
        proposalId,
        aiSuggestedKeys,
      );
    } catch (err) {
      logger.error(
        `Failed to record proposal ${proposalId} on draft ${draft._id}`,
        err,
      );
    }
    return { ok: true, value: { proposalId } };
  };

  return {
    async getDraft(draftId, viewer) {
      const draft = await prisma.changeproposalairecords.findDraftForRequester(
        draftId,
        viewer._id.toString(),
      );
      return draft == null
        ? fail({ code: 'not-found' })
        : { ok: true, value: toView(draft) };
    },

    async confirmDraft(draftId, viewer, request, meta) {
      const requesterId = viewer._id.toString();
      const draft = await prisma.changeproposalairecords.findDraftForRequester(
        draftId,
        requesterId,
      );
      if (draft == null) {
        return fail({ code: 'not-found' });
      }
      const now = new Date();
      if (!isConfirmable(draft, now)) {
        return fail({ code: 'not-held' });
      }
      const selected = selectOperations(draft, request);
      if (selected == null) {
        return fail({ code: 'invalid-selection' });
      }
      if (
        !(await prisma.changeproposalairecords.beginConfirm(
          draftId,
          requesterId,
          now,
        ))
      ) {
        return fail(await stateError(draftId, requesterId));
      }

      try {
        return await confirmLeased({
          draft,
          selected,
          viewer,
          request,
          meta,
        });
      } catch (err) {
        await prisma.changeproposalairecords.returnToHeld(draftId);
        throw err;
      }
    },

    async cancelDraft(draftId, viewer) {
      const requesterId = viewer._id.toString();
      const cancelled = await prisma.changeproposalairecords.cancelHeld(
        draftId,
        requesterId,
        new Date(),
      );
      return cancelled
        ? { ok: true }
        : fail(await stateError(draftId, requesterId));
    },
  };
};
