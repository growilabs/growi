import { createPatch } from 'diff';

import { apiv3Get } from '~/client/util/apiv3-client';
import loggerFactory from '~/utils/logger';

const logger = loggerFactory('growi:feature:change-proposal:client:diff');

export type RevisionBodyResult =
  | { readonly type: 'body'; readonly body: string }
  | { readonly type: 'unavailable' };

// Either body may carry CRLF: a proposed body is stored as it was submitted.
const toLf = (body: string): string => body.replace(/\r\n?/g, '\n');

export const fetchRevisionBody = async (
  revisionId: string,
  pageId: string,
): Promise<RevisionBodyResult> => {
  try {
    const res = await apiv3Get<{ revision: { body?: string } }>(
      `/revisions/${revisionId}`,
      { pageId },
    );
    const body = res.data.revision.body;
    return typeof body === 'string'
      ? { type: 'body', body }
      : { type: 'unavailable' };
  } catch (err) {
    logger.warn({ err }, 'Failed to fetch the base revision');
    return { type: 'unavailable' };
  }
};

export const buildProposedDiff = (input: {
  readonly label: string;
  readonly baseBody: string;
  readonly proposedBody: string;
}): string =>
  createPatch(input.label, toLf(input.baseBody), toLf(input.proposedBody));
