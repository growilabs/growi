import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IContributionsResponse } from '~/features/contribution-graph/interfaces/contribution';

import { ContributionGraph } from './ContributionGraph';

const swrState = vi.hoisted(() => ({
  data: undefined as IContributionsResponse | undefined,
}));

vi.mock('~/stores/use-contributions', () => ({
  useSWRxContributions: () => ({ data: swrState.data }),
}));
vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const todayString = (): string => new Date().toISOString().slice(0, 10);

const responseWith = (count: number): IContributionsResponse => ({
  contributions: [{ date: todayString(), count }],
  isMigrationInProgress: false,
});

const SCROLL_WIDTH = 800;

describe('ContributionGraph', () => {
  beforeEach(() => {
    swrState.data = undefined;
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(
      SCROLL_WIDTH,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('titles the graph with the number of contributions in the past year', () => {
    swrState.data = responseWith(5);

    render(<ContributionGraph userId="user-1" />);

    expect(
      screen.getByRole('heading', {
        level: 2,
        name: '5 contributions in the past year',
      }),
    ).toBeInTheDocument();
  });

  it('uses the generic title until the contributions arrive', () => {
    render(<ContributionGraph userId="user-1" />);

    expect(
      screen.getByRole('heading', {
        level: 2,
        name: 'user_home_page.contribution_graph',
      }),
    ).toBeInTheDocument();
  });

  it('starts at the most recent weeks and keeps the viewer position when the data is refreshed', () => {
    swrState.data = responseWith(5);
    const { container, rerender } = render(
      <ContributionGraph userId="user-1" />,
    );
    const scroller = container.querySelector<HTMLElement>(
      '[class*="graph-scroller"]',
    );
    if (scroller == null) throw new Error('scroll container not rendered');

    expect(scroller.scrollLeft).toBe(SCROLL_WIDTH);

    scroller.scrollLeft = 100;
    swrState.data = responseWith(6);
    act(() => {
      rerender(<ContributionGraph userId="user-1" />);
    });

    expect(
      screen.getByRole('heading', { name: '6 contributions in the past year' }),
    ).toBeInTheDocument();
    expect(scroller.scrollLeft).toBe(100);
  });
});
