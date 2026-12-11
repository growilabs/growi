import { ErrorV3 } from '@growi/core/dist/models';
import { render, screen, within } from '@testing-library/react';
import type { SWRResponse } from 'swr';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { IErrorV3 } from '~/interfaces/errors/v3-error';
import { useCurrentPageId } from '~/states/page';

import type {
  IBacklink,
  IBacklinkResponse,
  IBacklinksIndexState,
  ILinkTarget,
} from '../../interfaces/backlink';
import { useSWRxBacklinks } from '../stores/backlinks';
import { BacklinksPanel } from './BacklinksPanel';

// Echoes interpolation values so a test can see what the text was given.
vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params == null ? key : `${key} ${JSON.stringify(params)}`,
  }),
}));
vi.mock('~/states/page', () => ({
  useCurrentPageId: vi.fn(),
}));
vi.mock('../stores/backlinks', () => ({
  useSWRxBacklinks: vi.fn(),
}));

// WHY the assertion instead of mock<SWRResponse<...>>(): the panel branches on
// `error` / `data` being nullish, and mock<T>() auto-stubs every unspecified
// member with a (truthy) mock function -- an unset `error` would then look like a
// real error. Only the plain object keeps "not provided" == undefined.
const mockBacklinks = (
  overrides: Partial<SWRResponse<IBacklinkResponse, IErrorV3[]>>,
): void => {
  vi.mocked(useSWRxBacklinks).mockReturnValue(
    overrides as SWRResponse<IBacklinkResponse, IErrorV3[]>,
  );
};

const FULL_INDEX: IBacklinksIndexState = {
  coverage: 'all',
  coveredSince: null,
  hasSkippedPages: false,
};

const responseOf = (
  backlinks: IBacklink[],
  linkTargets: ILinkTarget[] = [],
  indexState: IBacklinksIndexState | null = FULL_INDEX,
): IBacklinkResponse => ({
  backlinks,
  linkTargets,
  indexState,
});

const TRASHED_AND_BROKEN: ILinkTarget[] = [
  { pageId: 'p-t', path: '/trash/best', targetState: 'trashed' },
  { pageId: null, path: '/parent/gone', targetState: 'broken' },
];

describe('BacklinksPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useCurrentPageId).mockReturnValue('page-1');
  });

  it('lists an item per incoming backlink', () => {
    // Arrange
    mockBacklinks({
      data: responseOf([
        { pageId: 'p-a', path: '/foo' },
        { pageId: 'p-b', path: '/bar' },
      ]),
      isLoading: false,
    });

    // Act
    render(<BacklinksPanel />);

    // Assert
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('foo')).toBeInTheDocument();
    expect(screen.getByText('bar')).toBeInTheDocument();
    expect(screen.queryByTestId('backlinks-empty')).not.toBeInTheDocument();
  });

  it('shows the empty state when there are no backlinks', () => {
    // Arrange
    mockBacklinks({ data: responseOf([]), isLoading: false });

    // Act
    render(<BacklinksPanel />);

    // Assert
    expect(screen.getByTestId('backlinks-empty')).toBeInTheDocument();
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
  });

  it('shows a loading state while data is undefined', () => {
    // Arrange
    mockBacklinks({ data: undefined, isLoading: true });

    // Act
    render(<BacklinksPanel />);

    // Assert: the loading indicator is shown, and neither the list nor the
    // empty state has appeared yet
    expect(screen.getByTestId('backlinks-loading')).toBeInTheDocument();
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
    expect(screen.queryByTestId('backlinks-empty')).not.toBeInTheDocument();
  });

  it('shows an error message instead of spinning forever when the fetch fails', () => {
    // Arrange: SWR reports a failed fetch as error set + data still undefined
    mockBacklinks({
      data: undefined,
      error: [new ErrorV3('failed to fetch backlinks')],
      isLoading: false,
    });

    // Act
    render(<BacklinksPanel />);

    // Assert: the failure is surfaced, and the panel is not stuck on loading
    expect(screen.getByTestId('backlinks-error')).toBeInTheDocument();
    expect(screen.queryByTestId('backlinks-loading')).not.toBeInTheDocument();
    expect(screen.queryByTestId('backlinks-empty')).not.toBeInTheDocument();
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
  });

  it('shows the empty state, not a spinner, when there is no current page id', () => {
    // Arrange: an empty / not-found page has no page id, so the hook never
    // fetches and stays at data undefined with isLoading false
    vi.mocked(useCurrentPageId).mockReturnValue(undefined);
    mockBacklinks({ data: undefined, isLoading: false });

    // Act
    render(<BacklinksPanel />);

    // Assert
    expect(screen.getByTestId('backlinks-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('backlinks-loading')).not.toBeInTheDocument();
  });

  describe('outgoing links needing attention', () => {
    it('lists trashed and broken outgoing links with their badges', () => {
      // Arrange
      mockBacklinks({
        data: responseOf([{ pageId: 'p-a', path: '/foo' }], TRASHED_AND_BROKEN),
        isLoading: false,
      });

      // Act
      render(<BacklinksPanel />);

      // Assert: the section holds exactly the two outgoing rows, each flagged
      const section = within(screen.getByTestId('backlinks-link-targets'));
      expect(
        section.getByText('backlinks.outgoing_needing_attention'),
      ).toBeInTheDocument();
      expect(section.getAllByRole('listitem')).toHaveLength(2);
      expect(
        section.getByText('backlinks.target_state.trashed'),
      ).toBeInTheDocument();
      expect(
        section.getByText('backlinks.target_state.broken'),
      ).toBeInTheDocument();

      // Assert: the incoming list is unchanged
      const incoming = within(screen.getByTestId('backlinks-list'));
      expect(incoming.getAllByRole('listitem')).toHaveLength(1);
      expect(incoming.getByText('foo')).toBeInTheDocument();
    });

    it('shows no outgoing section when no outgoing link needs attention', () => {
      // Arrange
      mockBacklinks({
        data: responseOf([{ pageId: 'p-a', path: '/foo' }]),
        isLoading: false,
      });

      // Act
      render(<BacklinksPanel />);

      // Assert
      expect(screen.getByTestId('backlinks-list')).toBeInTheDocument();
      expect(
        screen.queryByTestId('backlinks-link-targets'),
      ).not.toBeInTheDocument();
    });

    it('shows the outgoing section alongside the empty state when nothing links here', () => {
      // Arrange
      mockBacklinks({
        data: responseOf([], TRASHED_AND_BROKEN),
        isLoading: false,
      });

      // Act
      render(<BacklinksPanel />);

      // Assert
      expect(screen.getByTestId('backlinks-empty')).toBeInTheDocument();
      const section = within(screen.getByTestId('backlinks-link-targets'));
      expect(section.getAllByRole('listitem')).toHaveLength(2);
    });

    it('says the link status could not be checked when linkTargets is null, keeping the backlinks list', () => {
      // Arrange
      mockBacklinks({
        data: {
          backlinks: [{ pageId: 'p-a', path: '/foo' }],
          linkTargets: null,
          indexState: FULL_INDEX,
        },
        isLoading: false,
      });

      // Act
      render(<BacklinksPanel />);

      // Assert
      expect(screen.getByTestId('backlinks-list')).toBeInTheDocument();
      expect(
        screen.getByTestId('backlinks-link-status-unavailable'),
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId('backlinks-link-targets'),
      ).not.toBeInTheDocument();
    });

    it('does not show the unavailable message when linkTargets is an empty list', () => {
      // Arrange
      mockBacklinks({ data: responseOf([]), isLoading: false });

      // Act
      render(<BacklinksPanel />);

      // Assert
      expect(
        screen.queryByTestId('backlinks-link-status-unavailable'),
      ).not.toBeInTheDocument();
    });
  });

  // 4.4: a gated or in-progress backfill is a visible gap, not a silent one.
  describe('index state', () => {
    it('says which pages are not included when the index is partial', () => {
      // Arrange: a boundary built from local time, so it reads the same in any time zone. A
      // `maxPages` boundary is the Nth page's updatedAt, so it falls at any time of day.
      mockBacklinks({
        data: responseOf([{ pageId: 'p-a', path: '/foo' }], [], {
          coverage: 'partial',
          coveredSince: new Date(2026, 2, 1, 15, 42).toISOString(),
          hasSkippedPages: false,
        }),
        isLoading: false,
      });

      // Act
      render(<BacklinksPanel />);

      // Assert: the notice names the boundary to the minute, and the list is still shown
      const notice = screen.getByTestId('backlinks-index-notice');
      expect(notice).toHaveTextContent('backlinks.index_partial');
      expect(notice).toHaveTextContent('2026-03-01 15:42');
      expect(screen.getByTestId('backlinks-list')).toBeInTheDocument();
    });

    it('says the index is still being built when no run has covered the older pages', () => {
      // Arrange
      mockBacklinks({
        data: responseOf([], [], {
          coverage: 'none',
          coveredSince: null,
          hasSkippedPages: false,
        }),
        isLoading: false,
      });

      // Act
      render(<BacklinksPanel />);

      // Assert
      expect(screen.getByTestId('backlinks-index-notice')).toHaveTextContent(
        'backlinks.index_building',
      );
    });

    it('shows no notice when every page is indexed', () => {
      // Arrange
      mockBacklinks({
        data: responseOf([{ pageId: 'p-a', path: '/foo' }], [], FULL_INDEX),
        isLoading: false,
      });

      // Act
      render(<BacklinksPanel />);

      // Assert
      expect(
        screen.queryByTestId('backlinks-index-notice'),
      ).not.toBeInTheDocument();
    });

    it('shows no notice when the index state could not be read', () => {
      // Arrange
      mockBacklinks({
        data: responseOf([{ pageId: 'p-a', path: '/foo' }], [], null),
        isLoading: false,
      });

      // Act
      render(<BacklinksPanel />);

      // Assert
      expect(
        screen.queryByTestId('backlinks-index-notice'),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId('backlinks-list')).toBeInTheDocument();
    });
  });
});
