import type { JSX } from 'react';
import Link from 'next/link';
import type { IRevisionHasId } from '@growi/core';
import { returnPathForURL } from '@growi/core/dist/utils/path-utils';
import { createPatch } from 'diff';
import { html } from 'diff2html';
import { useTranslation } from 'next-i18next';
import urljoin from 'url-join';

import {
  buildDiff2HtmlOptions,
  useDiff2HtmlColorScheme,
} from '~/features/change-proposal/client/shared';

import UserDate from '../../../components/User/UserDate';

import styles from './RevisionDiff.module.scss';

import '~/features/change-proposal/client/shared/diff2html.vendor-styles.prebuilt';

const moduleClass = styles['revision-diff-container'];

type RevisioinDiffProps = {
  currentRevision: IRevisionHasId;
  previousRevision: IRevisionHasId;
  revisionDiffOpened: boolean;
  isWordWrapEnabled: boolean;
  currentPageId: string;
  currentPagePath: string;
  onClose: () => void;
};

export const RevisionDiff = (props: RevisioinDiffProps): JSX.Element => {
  const { t } = useTranslation();

  const {
    currentRevision,
    previousRevision,
    revisionDiffOpened,
    isWordWrapEnabled,
    currentPageId,
    currentPagePath,
    onClose,
  } = props;

  const colorScheme = useDiff2HtmlColorScheme();

  const previousText =
    currentRevision._id === previousRevision._id ? '' : previousRevision.body;

  const patch = createPatch(
    currentRevision.pageId, // currentRevision.path is DEPRECATED
    previousText,
    currentRevision.body,
  );

  const diffViewHTML = revisionDiffOpened
    ? html(patch, buildDiff2HtmlOptions(colorScheme))
    : '';

  const diffView = { __html: diffViewHTML };

  return (
    <div className={`${moduleClass} ${isWordWrapEnabled ? 'word-wrap' : ''}`}>
      <div className="container">
        <div className="row mt-2">
          <div className="col px-0 py-2">
            <span className="fw-bold">
              {t('page_history.comparing_source')}
            </span>
            <Link
              href={urljoin(
                returnPathForURL(currentPagePath, currentPageId),
                `?revisionId=${previousRevision._id}`,
              )}
              className="small ms-2
                link-created-at
                link-secondary link-opacity-75 link-opacity-100-hover
                link-offset-2 link-underline-opacity-25 link-underline-opacity-100-hover"
              onClick={onClose}
              prefetch={false}
            >
              <UserDate dateTime={previousRevision.createdAt} />
            </Link>
          </div>
          <div className="col px-0 py-2">
            <span className="fw-bold">
              {t('page_history.comparing_target')}
            </span>
            <Link
              href={urljoin(
                returnPathForURL(currentPagePath, currentPageId),
                `?revisionId=${currentRevision._id}`,
              )}
              className="small ms-2
                link-created-at
                link-secondary link-opacity-75 link-opacity-100-hover
                link-offset-2 link-underline-opacity-25 link-underline-opacity-100-hover"
              onClick={onClose}
              prefetch={false}
            >
              <UserDate dateTime={currentRevision.createdAt} />
            </Link>
          </div>
        </div>
      </div>
      <div
        className="revision-history-diff pb-1"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: diff view is pre-sanitized HTML
        dangerouslySetInnerHTML={diffView}
      />
    </div>
  );
};
