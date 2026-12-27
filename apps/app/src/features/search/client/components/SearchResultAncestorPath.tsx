import type { JSX } from 'react';
import { Fragment, memo, useMemo } from 'react';
import Link from 'next/link';
import { pagePathUtils } from '@growi/core/dist/utils';

import type { AncestorPathNode } from '~/client/util/build-ancestor-path-nodes';
import { buildAncestorPathNodes } from '~/client/util/build-ancestor-path-nodes';
import { parsePagePath } from '~/client/util/format-truncated-page-path';
import { PagePathHierarchicalLink } from '~/components/Common/PagePathHierarchicalLink';
import { LinkedPagePath } from '~/models/linked-page-path';

import { usePathCollapseLevel } from '../hooks/use-path-collapse-level';
import { PathSeparator } from './PathSeparator';
import {
  FIXED_PART_CLASS_NAME,
  ROW_CLASS_NAME,
} from './truncated-path-row-classes';

import styles from './TruncatedPathRow.module.scss';

const { isTrashPage, isTrashTopPage } = pagePathUtils;

interface SearchResultAncestorPathProps {
  readonly path: string;
  readonly highlightedPath?: string | null;
}

// PagePathHierarchicalLink renders only its root branch (home/trash icon and
// the "/" after it) for the root node, so it is reused as-is for the row head.
const ROOT_LINKED_PAGE_PATH = new LinkedPagePath('/');

const AncestorNode = ({
  node,
}: {
  readonly node: AncestorPathNode;
}): JSX.Element => {
  if (node.type === 'ellipsis') {
    return <span className={`${FIXED_PART_CLASS_NAME} text-muted`}>…</span>;
  }

  return (
    <Link href={node.href} prefetch={false} className={FIXED_PART_CLASS_NAME}>
      {node.highlightedHtml != null ? (
        <span
          // biome-ignore lint/security/noDangerouslySetInnerHtml: highlight markup is sanitized
          dangerouslySetInnerHTML={{ __html: node.highlightedHtml }}
        />
      ) : (
        node.text
      )}
    </Link>
  );
};

// Hrefs are unique, and a plan holds at most one ellipsis.
const nodeKey = (node: AncestorPathNode): string =>
  node.type === 'ellipsis' ? 'ellipsis' : node.href;

/**
 * Ancestor portion of a search result row on a single line, folded into an
 * ellipsis the same way as the search modal. The page name is rendered
 * separately by the caller. The full path is exposed via `title`.
 */
export const SearchResultAncestorPath = memo(
  ({ path, highlightedPath }: SearchResultAncestorPathProps): JSX.Element => {
    const parsed = useMemo(() => parsePagePath(path), [path]);
    const { containerRef, collapseLevel } = usePathCollapseLevel(
      parsed,
      highlightedPath,
    );
    const { nodes, fullPath } = useMemo(
      () => buildAncestorPathNodes(parsed, highlightedPath, collapseLevel),
      [parsed, highlightedPath, collapseLevel],
    );
    // Like PageListItemL's legacy row, the trash icon marks pages *inside*
    // /trash; the /trash page itself sits directly under the top page.
    const isInTrash = isTrashPage(path) && !isTrashTopPage(path);

    return (
      <span
        ref={containerRef}
        className={`${styles.row} ${ROW_CLASS_NAME}`}
        title={fullPath}
      >
        <PagePathHierarchicalLink
          linkedPagePath={ROOT_LINKED_PAGE_PATH}
          isInTrash={isInTrash}
        />
        {nodes.map((node, index) => (
          <Fragment key={nodeKey(node)}>
            {index > 0 && <PathSeparator />}
            <AncestorNode node={node} />
          </Fragment>
        ))}
      </span>
    );
  },
);
