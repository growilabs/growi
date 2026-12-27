import type { JSX } from 'react';
import dynamic from 'next/dynamic';

import styles from './UserContributionGraph.module.scss';

const placeholderClass = styles.placeholder ?? '';

// biome-ignore-start lint/style/noRestrictedImports: no-problem dynamic import
const ContributionGraph = dynamic(
  () =>
    import('~/client/components/ContributionGraph/ContributionGraph').then(
      (mod) => mod.ContributionGraph,
    ),
  // Reserve the graph's height so the page body below does not jump when it appears
  { ssr: false, loading: () => <div className={placeholderClass} /> },
);
// biome-ignore-end lint/style/noRestrictedImports: no-problem dynamic import

type Props = {
  userId: string;
};

export const UserContributionGraph = ({ userId }: Props): JSX.Element => {
  return (
    <section className="d-edit-none mb-5">
      <ContributionGraph userId={userId} />
    </section>
  );
};
