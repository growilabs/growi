import type { JSX } from 'react';
import Link from 'next/link';
import { DevidedPagePath } from '@growi/core/dist/models';
import { pathUtils } from '@growi/core/dist/utils';

import { PagePathHierarchicalLink } from '~/components/Common/PagePathHierarchicalLink';
import { LinkedPagePath } from '~/models/linked-page-path';

const { returnPathForURL } = pathUtils;

type AttachedPageLinkProps = {
  readonly path: string;
  readonly pageId: string;
  readonly latterClassName: string;
  // When set, the parent-path links are wrapped in a div with these classes.
  readonly formerWrapperClassName?: string;
};

/** The attached page's path: parent-path links followed by a link to the page. */
export const AttachedPageLink = ({
  path,
  pageId,
  latterClassName,
  formerWrapperClassName,
}: AttachedPageLinkProps): JSX.Element => {
  const dividedPath = new DevidedPagePath(path, false);
  const former = (
    <PagePathHierarchicalLink
      linkedPagePath={new LinkedPagePath(dividedPath.former)}
    />
  );

  return (
    <>
      {formerWrapperClassName != null ? (
        <div className={formerWrapperClassName}>{former}</div>
      ) : (
        former
      )}
      <Link
        href={returnPathForURL(path, pageId)}
        prefetch={false}
        className={latterClassName}
      >
        {new LinkedPagePath(dividedPath.latter).pathName}
      </Link>
    </>
  );
};
