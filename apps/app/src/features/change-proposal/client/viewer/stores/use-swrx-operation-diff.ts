import type { SWRResponse } from 'swr';
import useSWR from 'swr';

import { apiv3Post } from '~/client/util/apiv3-client';
import type {
  RevisionDiffRequestPair,
  RevisionDiffResponse,
} from '~/features/revision-diff/interfaces';
import loggerFactory from '~/utils/logger';

import type { OperationView } from '../../../interfaces';
import { APPLIED_AT_LEAST_ONCE_STATUSES } from '../../../interfaces';
import { buildProposedDiff, fetchRevisionBody } from '../../shared/diff';

const logger = loggerFactory(
  'growi:feature:change-proposal:viewer:use-swrx-operation-diff',
);

const ENDPOINT = '/revisions/diff';
const PROPOSED_KEY = '/change-proposals/proposed-diff';

export type OperationDiffResult =
  | { readonly type: 'diff'; readonly unifiedDiff: string }
  | { readonly type: 'unavailable' };

export type DiffSource =
  | { readonly type: 'revisions'; readonly pair: RevisionDiffRequestPair }
  | {
      readonly type: 'proposed';
      readonly label: string;
      // null for a create: the diff is against an empty body
      readonly base: {
        readonly pageId: string;
        readonly revisionId: string;
      } | null;
      readonly proposedBody: string;
    }
  | { readonly type: 'no-diff' }
  | { readonly type: 'unavailable' };

const NO_DIFF: DiffSource = { type: 'no-diff' };
const UNAVAILABLE: DiffSource = { type: 'unavailable' };

const toProposedSource = (op: OperationView): DiffSource => {
  // An empty string is a valid proposed body.
  if (op.proposedBody == null) {
    return UNAVAILABLE;
  }
  const label = op.page?.path ?? op.path ?? op.key;
  if (op.type === 'create') {
    return {
      type: 'proposed',
      label,
      base: null,
      proposedBody: op.proposedBody,
    };
  }
  const pageId = op.page?.id;
  if (pageId == null || op.baseRevisionId == null) {
    return UNAVAILABLE;
  }
  return {
    type: 'proposed',
    label,
    base: { pageId, revisionId: op.baseRevisionId },
    proposedBody: op.proposedBody,
  };
};

export const toDiffSource = (op: OperationView): DiffSource => {
  if (op.type !== 'edit' && op.type !== 'create') {
    return NO_DIFF;
  }
  if (op.status === 'pending') {
    return toProposedSource(op);
  }
  if (!APPLIED_AT_LEAST_ONCE_STATUSES.includes(op.status)) {
    return NO_DIFF;
  }

  const pageId = op.page?.id;
  const toRevisionId = op.resultRevisionId;
  if (pageId == null || toRevisionId == null) {
    return UNAVAILABLE;
  }

  if (op.type === 'create') {
    return {
      type: 'revisions',
      pair: { pageId, fromRevisionId: null, toRevisionId },
    };
  }

  if (op.baseRevisionId == null) {
    return UNAVAILABLE;
  }
  return {
    type: 'revisions',
    pair: { pageId, fromRevisionId: op.baseRevisionId, toRevisionId },
  };
};

const fetchRevisionsDiff = async (
  pair: RevisionDiffRequestPair,
): Promise<OperationDiffResult> => {
  try {
    const res = await apiv3Post<RevisionDiffResponse>(ENDPOINT, {
      pairs: [pair],
    });
    const item = res.data.results[0];
    if (item?.status === 'ok') {
      return { type: 'diff', unifiedDiff: item.diff };
    }
    return { type: 'unavailable' };
  } catch (err) {
    logger.warn({ err }, 'Failed to fetch the operation diff');
    return { type: 'unavailable' };
  }
};

const buildOperationDiff = async (
  source: Extract<DiffSource, { type: 'proposed' }>,
): Promise<OperationDiffResult> => {
  let baseBody = '';
  if (source.base != null) {
    const base = await fetchRevisionBody(
      source.base.revisionId,
      source.base.pageId,
    );
    if (base.type === 'unavailable') {
      return { type: 'unavailable' };
    }
    baseBody = base.body;
  }
  return {
    type: 'diff',
    unifiedDiff: buildProposedDiff({
      label: source.label,
      baseBody,
      proposedBody: source.proposedBody,
    }),
  };
};

const fetchOperationDiff = (
  source: DiffSource,
): Promise<OperationDiffResult> => {
  switch (source.type) {
    case 'revisions':
      return fetchRevisionsDiff(source.pair);
    case 'proposed':
      return buildOperationDiff(source);
    case 'no-diff':
    case 'unavailable':
      return Promise.resolve({ type: 'unavailable' });
  }
};

const toSwrKey = (
  source: DiffSource,
  opKey: string,
): readonly string[] | null => {
  switch (source.type) {
    case 'revisions': {
      const { pageId, fromRevisionId, toRevisionId } = source.pair;
      return [ENDPOINT, pageId, fromRevisionId ?? '', toRevisionId];
    }
    case 'proposed':
      // An operation key is a UUID, and its proposed body never changes.
      return [PROPOSED_KEY, opKey];
    case 'unavailable':
      return [ENDPOINT, 'unavailable', opKey];
    case 'no-diff':
      return null;
  }
};

export const useSWRxOperationDiff = (
  op: OperationView,
  isOpen: boolean,
): SWRResponse<OperationDiffResult, Error> => {
  const source = toDiffSource(op);
  const key = isOpen ? toSwrKey(source, op.key) : null;

  return useSWR<OperationDiffResult, Error>(
    key,
    () => fetchOperationDiff(source),
    { revalidateOnFocus: false },
  );
};
