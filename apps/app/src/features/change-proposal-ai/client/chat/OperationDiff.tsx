import { type JSX, useMemo } from 'react';
import { createPatch } from 'diff';
import { html } from 'diff2html';
import { useTranslation } from 'next-i18next';
import useSWRImmutable from 'swr/immutable';

import { apiv3Get } from '~/client/util/apiv3-client';
import {
  buildDiff2HtmlOptions,
  useDiff2HtmlColorScheme,
} from '~/features/change-proposal/client/shared';
import type { OperationType } from '~/features/change-proposal/interfaces';
import loggerFactory from '~/utils/logger';

import '~/features/change-proposal/client/shared/diff2html.vendor-styles.prebuilt';

const logger = loggerFactory(
  'growi:feature:change-proposal-ai:client:operation-diff',
);

export type OperationDiffOperation = {
  readonly key: string;
  readonly type: OperationType;
  readonly page?: { readonly id: string; readonly path: string };
  readonly path?: string;
  readonly baseRevisionId?: string;
  readonly proposedBody?: string;
};

type BaseBodyResult =
  | { readonly type: 'body'; readonly body: string }
  | { readonly type: 'unavailable' };

// Revision bodies may carry CRLF; the proposed body is LF.
const toLf = (body: string): string => body.replace(/\r\n?/g, '\n');

const fetchBaseBody = async (
  revisionId: string,
  pageId: string,
): Promise<BaseBodyResult> => {
  try {
    const res = await apiv3Get<{ revision: { body: string } }>(
      `/revisions/${revisionId}`,
      { pageId },
    );
    return { type: 'body', body: toLf(res.data.revision.body) };
  } catch (err) {
    logger.warn({ err }, 'Failed to fetch the base revision');
    return { type: 'unavailable' };
  }
};

const Message = ({ children }: { children: string }): JSX.Element => (
  <p className="small text-muted my-2">{children}</p>
);

const DiffView = ({
  base,
  proposed,
  label,
}: {
  readonly base: string;
  readonly proposed: string;
  readonly label: string;
}): JSX.Element => {
  const colorScheme = useDiff2HtmlColorScheme();
  const diffHtml = useMemo(
    () => ({
      __html: html(
        createPatch(label, base, proposed),
        buildDiff2HtmlOptions(colorScheme),
      ),
    }),
    [base, proposed, label, colorScheme],
  );

  return (
    <div
      className="mt-2"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: diff2html escapes the diff content
      dangerouslySetInnerHTML={diffHtml}
    />
  );
};

const EditDiff = ({
  operation,
}: {
  readonly operation: OperationDiffOperation;
}): JSX.Element => {
  const { t } = useTranslation();
  const { baseRevisionId, proposedBody, page } = operation;
  const pageId = page?.id;
  const key =
    baseRevisionId != null && pageId != null
      ? ['/revisions', pageId, baseRevisionId]
      : null;

  const { data } = useSWRImmutable<BaseBodyResult>(key, ([, id, revisionId]) =>
    fetchBaseBody(revisionId, id),
  );

  if (key == null || proposedBody == null || data?.type === 'unavailable') {
    return (
      <Message>
        {t('change_proposal_viewer.operation.diff_unavailable')}
      </Message>
    );
  }
  if (data == null) {
    return (
      <Message>{t('change_proposal_viewer.operation.diff_loading')}</Message>
    );
  }
  return (
    <DiffView
      base={data.body}
      proposed={proposedBody}
      label={page?.path ?? operation.key}
    />
  );
};

export const OperationDiff = ({
  operation,
}: {
  readonly operation: OperationDiffOperation;
}): JSX.Element => {
  const { t } = useTranslation();

  if (operation.type === 'create') {
    return operation.proposedBody == null ? (
      <Message>
        {t('change_proposal_viewer.operation.diff_unavailable')}
      </Message>
    ) : (
      <pre className="mt-2 mb-0 p-2 border rounded text-break">
        {operation.proposedBody}
      </pre>
    );
  }
  return <EditDiff operation={operation} />;
};
