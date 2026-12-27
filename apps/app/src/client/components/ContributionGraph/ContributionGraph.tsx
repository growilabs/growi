import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'next-i18next';

import { useSWRxContributions } from '~/stores/use-contributions';

import {
  getColorLevel,
  getMonthLabels,
  getPaddedContributions,
} from './utils/contribution-graph-utils';

import styles from './ContributionGraph.module.scss';

// A tooltip is about 12 columns wide, so the columns near either edge align it
// inward to keep it inside the horizontally scrolling box
const TOOLTIP_EDGE_COLUMNS = 7;

const getTooltipAlignClass = (index: number, total: number): string => {
  const column = Math.floor(index / 7);
  const lastColumn = Math.floor((total - 1) / 7);
  if (column < TOOLTIP_EDGE_COLUMNS) {
    return styles['tooltip-start'] ?? '';
  }
  if (lastColumn - column < TOOLTIP_EDGE_COLUMNS) {
    return styles['tooltip-end'] ?? '';
  }
  return '';
};

export const ContributionGraph = ({ userId }: { userId: string }) => {
  const { t } = useTranslation();
  const [isClient, setIsClient] = useState(false);
  const { data } = useSWRxContributions(userId);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const hasScrolledToLatestRef = useRef(false);

  useEffect(() => {
    setIsClient(true);
  }, []);

  const isMigrationInProgress = data?.isMigrationInProgress === true;

  const contributions = useMemo(() => {
    if (!isClient || data?.contributions == null || isMigrationInProgress) {
      return [];
    }
    return getPaddedContributions(data.contributions, new Date());
  }, [data, isClient, isMigrationInProgress]);

  const monthLabels = useMemo(() => {
    return getMonthLabels(contributions);
  }, [contributions]);

  const totalContributions = useMemo(() => {
    return contributions.reduce((sum, cont) => sum + cont.count, 0);
  }, [contributions]);

  // On narrow screens the graph scrolls inside its box; start from the most recent weeks
  // once, and leave later data refreshes alone so the viewer's scroll position is kept
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (
      scroller == null ||
      contributions.length === 0 ||
      hasScrolledToLatestRef.current
    ) {
      return;
    }
    scroller.scrollLeft = scroller.scrollWidth;
    hasScrolledToLatestRef.current = true;
  }, [contributions]);

  const heading =
    contributions.length > 0
      ? `${totalContributions} contributions in the past year`
      : t('user_home_page.contribution_graph');

  if (isClient && isMigrationInProgress) {
    return (
      <div className={styles['contribution-graph']}>
        <h2 className={styles['graph-heading']}>{heading}</h2>
        <div className={styles['contribution-box']}>
          <div className={styles['migration-in-progress']}>
            {t('user_home_page.contribution_migration_in_progress')}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={styles['contribution-graph']}>
      <h2 className={styles['graph-heading']}>{heading}</h2>
      <div className={styles['contribution-box']}>
        <div ref={scrollerRef} className={styles['graph-scroller']}>
          <div
            className={styles['month-labels']}
            style={{ marginLeft: '32px' }}
          >
            {monthLabels.map((label) => (
              <span
                key={`${label.month}-${label.index}`}
                style={{ gridColumnStart: label.index + 1 }}
              >
                {label.month}
              </span>
            ))}
          </div>

          <div className={styles['graph-and-days']}>
            <div className={styles['day-labels']}>
              <span>Sun</span>
              <span>Mon</span>
              <span>Tue</span>
              <span>Wed</span>
              <span>Thu</span>
              <span>Fri</span>
              <span>Sat</span>
            </div>

            <div className={styles['graph-grid']}>
              {contributions.map((day, i) => {
                const levelClass = getColorLevel(day.count);
                const tooltipClass = getTooltipAlignClass(
                  i,
                  contributions.length,
                );
                return (
                  <div
                    key={day.date}
                    className={`${styles['graph-square']} ${styles[levelClass]} ${tooltipClass}`}
                    data-tooltip={`${day.count} contributions on ${day.date}`}
                  />
                );
              })}
            </div>
          </div>
        </div>

        <div className={styles['info-bar']}>
          <div className={styles['color-guide']}>
            <span>Less</span>
            <div className={`${styles['graph-square']} ${styles['level-0']}`} />
            <div className={`${styles['graph-square']} ${styles['level-1']}`} />
            <div className={`${styles['graph-square']} ${styles['level-2']}`} />
            <div className={`${styles['graph-square']} ${styles['level-3']}`} />
            <div className={`${styles['graph-square']} ${styles['level-4']}`} />
            <span>More</span>
          </div>
        </div>
      </div>
    </div>
  );
};
