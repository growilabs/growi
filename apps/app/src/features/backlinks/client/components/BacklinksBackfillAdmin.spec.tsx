import type { JSX, ReactNode } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';

import { SocketEventName } from '~/interfaces/websocket';

import type {
  BacklinksBackfillJobState,
  BacklinksBackfillProgressData,
  BacklinksBackfillState,
} from '../../interfaces/page-link-backfill';
import { BacklinksBackfillAdmin } from './BacklinksBackfillAdmin';

const mocks = vi.hoisted(() => ({
  apiv3Get: vi.fn(),
  apiv3Post: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  useAdminSocket: vi.fn(),
}));

// Echoes interpolation values so a test can see what the text was given.
vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params == null ? key : `${key} ${JSON.stringify(params)}`,
  }),
}));
vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Get: mocks.apiv3Get,
  apiv3Post: mocks.apiv3Post,
}));
vi.mock('~/client/util/toastr', () => ({
  toastError: mocks.toastError,
  toastSuccess: mocks.toastSuccess,
}));
vi.mock('~/features/admin/states/socket-io', () => ({
  useAdminSocket: mocks.useAdminSocket,
}));

const K = 'admin:backlinks_backfill';

// Midday UTC, so the dates read as the same day in any time zone.
const COVERED_SINCE = '2026-03-01T12:00:00.000Z';
const RETRY_AT = '2026-03-02T12:00:00.000Z';
const COMPLETED_AT = '2026-03-03T12:00:00.000Z';

const stateOf = (
  overrides: Partial<BacklinksBackfillState> = {},
): BacklinksBackfillState => ({
  status: 'idle',
  stopRequested: false,
  processed: 0,
  runTotal: null,
  skippedPages: 0,
  coverage: 'none',
  coveredSince: null,
  completedAt: null,
  lastError: null,
  failedAttempts: 0,
  retryAt: null,
  notIncludedCount: null,
  notIndexed: null,
  ...overrides,
});

/** What Start, Stop and Resume answer with: the job state, without the page counts. */
const jobStateOf = (
  overrides: Partial<BacklinksBackfillJobState> = {},
): BacklinksBackfillJobState => {
  const {
    notIncludedCount: _onlyGetCounts,
    notIndexed: _notIndexed,
    ...jobState
  } = stateOf(overrides);
  return jobState;
};

const RUNNING = stateOf({ status: 'running', processed: 10, runTotal: 100 });

/** The coverage a `complete` event carries: after a run over all pages, and with none built. */
const ALL_COVERED = {
  coverage: 'all',
  coveredSince: null,
  completedAt: COMPLETED_AT,
} as const;
const NOT_COVERED = {
  coverage: 'none',
  coveredSince: null,
  completedAt: null,
} as const;

/** The admin socket as the server drives it: `serverEmit` reaches every listener still on. */
const createFakeSocket = () => {
  const listeners = new Map<string, Set<(data: unknown) => void>>();
  return {
    on: vi.fn((event: string, listener: (data: unknown) => void) => {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
    }),
    off: vi.fn((event: string, listener: (data: unknown) => void) => {
      listeners.get(event)?.delete(listener);
    }),
    serverEmit: (event: string, data: unknown) => {
      for (const listener of listeners.get(event) ?? []) listener(data);
    },
  };
};

const emitProgress = (
  socket: ReturnType<typeof createFakeSocket>,
  data: BacklinksBackfillProgressData,
) =>
  act(() => {
    socket.serverEmit(SocketEventName.BacklinksBackfillProgress, data);
  });

const respondWith = (
  state: BacklinksBackfillState | BacklinksBackfillJobState,
) => ({ data: { state } });

/** First read answers `state`; later reads never settle, so only the socket can move the view. */
const serveOnceThenHang = (state: BacklinksBackfillState) => {
  mocks.apiv3Get
    .mockResolvedValueOnce(respondWith(state))
    .mockReturnValue(new Promise(() => {}));
};

const wrapper = ({ children }: { children: ReactNode }): JSX.Element => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    {children}
  </SWRConfig>
);

const renderAdmin = () => render(<BacklinksBackfillAdmin />, { wrapper });

const button = (name: string) => screen.queryByRole('button', { name });
const START = `${K}.start`;
const STOP = `${K}.stop`;
const RESUME = `${K}.resume`;
const START_SKIPPED = `${K}.start_skipped`;
const CLEAR_SKIPPED = `${K}.clear_skipped`;

const notIndexedOf = (count: number, overCapCount = 0) => ({
  count,
  overCapCount,
});
const ignoreSizeCapBox = () =>
  screen.queryByRole('checkbox', { name: new RegExp(`${K}.ignore_size_cap `) });

describe('BacklinksBackfillAdmin', () => {
  let socket: ReturnType<typeof createFakeSocket>;

  beforeEach(() => {
    vi.clearAllMocks();
    socket = createFakeSocket();
    mocks.useAdminSocket.mockReturnValue(socket);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('states (design.md, "Admin settings (what the admin sees)")', () => {
    it('not started: says so, and offers the scope and Start', async () => {
      mocks.apiv3Get.mockResolvedValue(respondWith(stateOf()));

      renderAdmin();

      const status = await screen.findByTestId('backfill-status');
      expect(status).toHaveTextContent(`${K}.not_started`);
      expect(button(START)).toBeEnabled();
      expect(screen.getByLabelText(`${K}.scope_all`)).toBeInTheDocument();
      expect(button(STOP)).not.toBeInTheDocument();
      expect(button(RESUME)).not.toBeInTheDocument();
    });

    it('running: shows processed of runTotal with a percent, Stop, and a disabled Start', async () => {
      mocks.apiv3Get.mockResolvedValue(respondWith(RUNNING));

      renderAdmin();

      const progress = await screen.findByTestId('backfill-progress');
      expect(progress).toHaveTextContent('"processed":10');
      expect(progress).toHaveTextContent('"total":100');
      expect(progress).toHaveTextContent('"percent":10');
      expect(button(STOP)).toBeEnabled();
      expect(button(START)).toBeDisabled();
      expect(button(RESUME)).not.toBeInTheDocument();
    });

    it('running: shows skipped pages as their own count', async () => {
      mocks.apiv3Get.mockResolvedValue(
        respondWith({ ...RUNNING, skippedPages: 3 }),
      );

      renderAdmin();

      expect(await screen.findByTestId('backfill-skipped')).toHaveTextContent(
        '"skipped":3',
      );
    });

    it('stopping: says "Stopping…" and offers no control', async () => {
      mocks.apiv3Get.mockResolvedValue(
        respondWith({ ...RUNNING, stopRequested: true }),
      );

      renderAdmin();

      expect(await screen.findByTestId('backfill-status')).toHaveTextContent(
        `${K}.stopping`,
      );
      expect(screen.queryAllByRole('button')).toHaveLength(0);
    });

    it('failed with a retry due: shows the error, when it retries and which retry, Stop and Resume, and a disabled Start', async () => {
      mocks.apiv3Get.mockResolvedValue(
        respondWith(
          stateOf({
            status: 'failed',
            lastError: 'connection lost',
            failedAttempts: 2,
            retryAt: RETRY_AT,
          }),
        ),
      );

      renderAdmin();

      const status = await screen.findByTestId('backfill-status');
      expect(status).toHaveTextContent('connection lost');
      expect(status).toHaveTextContent(`${K}.retry_at`);
      expect(status).toHaveTextContent('2026-03-02');
      expect(status).toHaveTextContent('"attempt":2');
      expect(status).toHaveTextContent('"max":3');
      expect(button(STOP)).toBeEnabled();
      expect(button(RESUME)).toBeEnabled();
      expect(button(START)).toBeDisabled();
    });

    it('failed with no retry due: shows the error and that it is not retried, Resume, and Start', async () => {
      mocks.apiv3Get.mockResolvedValue(
        respondWith(
          stateOf({
            status: 'failed',
            lastError: 'connection lost',
            failedAttempts: 4,
          }),
        ),
      );

      renderAdmin();

      const status = await screen.findByTestId('backfill-status');
      expect(status).toHaveTextContent('connection lost');
      expect(status).toHaveTextContent(`${K}.failed_no_retry`);
      expect(button(RESUME)).toBeEnabled();
      expect(button(START)).toBeEnabled();
      expect(button(STOP)).not.toBeInTheDocument();
    });

    it('stopped: shows where it stopped, Resume, and Start', async () => {
      mocks.apiv3Get.mockResolvedValue(
        respondWith(
          stateOf({ status: 'stopped', processed: 40, runTotal: 100 }),
        ),
      );

      renderAdmin();

      const status = await screen.findByTestId('backfill-status');
      expect(status).toHaveTextContent(`${K}.stopped`);
      expect(status).toHaveTextContent('"processed":40');
      expect(status).toHaveTextContent('"total":100');
      expect(button(RESUME)).toBeEnabled();
      expect(button(START)).toBeEnabled();
      expect(button(STOP)).not.toBeInTheDocument();
    });

    it('partial coverage: names the boundary and about how many pages are not included, and keeps Start', async () => {
      mocks.apiv3Get.mockResolvedValue(
        respondWith(
          stateOf({
            status: 'complete',
            coverage: 'partial',
            coveredSince: COVERED_SINCE,
            notIncludedCount: 321,
          }),
        ),
      );

      renderAdmin();

      const status = await screen.findByTestId('backfill-status');
      expect(status).toHaveTextContent(`${K}.partial`);
      // Each value is a phrase naming what the label covers, not a bare date or count.
      const [built, notBuilt] = within(status).getAllByRole('definition');
      expect(built).toHaveTextContent(`${K}.built_pages`);
      expect(built).toHaveTextContent('2026-03-01');
      expect(notBuilt).toHaveTextContent(`${K}.not_built_pages`);
      expect(notBuilt).toHaveTextContent('"pages":321');
      expect(button(START)).toBeEnabled();
      expect(screen.getByLabelText(`${K}.scope_all`)).toBeInTheDocument();
    });

    // design.md's table has no "complete" row: the coverage row shows, with the last run at 100%.
    it("after a completed run: shows the coverage line and the finished run's progress at 100%", async () => {
      mocks.apiv3Get.mockResolvedValue(
        respondWith(
          stateOf({
            status: 'complete',
            coverage: 'partial',
            coveredSince: COVERED_SINCE,
            processed: 150,
            runTotal: 150,
          }),
        ),
      );

      renderAdmin();

      expect(await screen.findByTestId('backfill-status')).toHaveTextContent(
        `${K}.partial`,
      );
      expect(screen.getByTestId('backfill-progress')).toHaveTextContent(
        '"percent":100',
      );
      expect(button(START)).toBeEnabled();
    });

    it('after a run that covered nothing new: says not started, with no finished-run bar', async () => {
      mocks.apiv3Get.mockResolvedValue(
        respondWith(stateOf({ status: 'complete', processed: 0, runTotal: 0 })),
      );

      renderAdmin();

      expect(await screen.findByTestId('backfill-status')).toHaveTextContent(
        `${K}.not_started`,
      );
      expect(screen.queryByTestId('backfill-progress')).not.toBeInTheDocument();
      expect(button(START)).toBeEnabled();
    });

    it('all pages covered: says so with the completion time and offers no control', async () => {
      mocks.apiv3Get.mockResolvedValue(
        respondWith(
          stateOf({
            status: 'complete',
            coverage: 'all',
            completedAt: COMPLETED_AT,
          }),
        ),
      );

      renderAdmin();

      const status = await screen.findByTestId('backfill-status');
      expect(status).toHaveTextContent(`${K}.all`);
      expect(status).toHaveTextContent('2026-03-03');
      expect(button(START)).not.toBeInTheDocument();
      expect(screen.queryAllByRole('button')).toHaveLength(0);
    });
  });

  describe('live progress', () => {
    it("updates a started run's progress from the admin socket, without a reload", async () => {
      serveOnceThenHang(RUNNING);
      renderAdmin();
      await screen.findByTestId('backfill-progress');

      emitProgress(socket, {
        status: 'running',
        processed: 50,
        runTotal: 100,
        skippedPages: 0,
      });

      const progress = screen.getByTestId('backfill-progress');
      expect(progress).toHaveTextContent('"processed":50');
      expect(progress).toHaveTextContent('"percent":50');
    });

    it('reads 99% with the count capped at runTotal while processed passes it, and 100% only once complete', async () => {
      serveOnceThenHang(
        stateOf({ status: 'running', processed: 160, runTotal: 150 }),
      );
      renderAdmin();

      const progress = await screen.findByTestId('backfill-progress');
      expect(progress).toHaveTextContent('"processed":150');
      expect(progress).toHaveTextContent('"percent":99');

      emitProgress(socket, {
        status: 'complete',
        processed: 165,
        runTotal: 150,
        skippedPages: 0,
        ...ALL_COVERED,
      });

      const done = screen.getByTestId('backfill-progress');
      expect(done).toHaveTextContent('"processed":150');
      expect(done).toHaveTextContent('"percent":100');
      const status = screen.getByTestId('backfill-status');
      expect(status).toHaveTextContent(`${K}.all`);
      expect(status).toHaveTextContent('2026-03-03');
    });

    it('keeps the finished first run on screen when the read after it fails', async () => {
      mocks.apiv3Get
        .mockResolvedValueOnce(respondWith(RUNNING))
        .mockRejectedValue(new Error('network'));
      renderAdmin();
      await screen.findByTestId('backfill-progress');

      emitProgress(socket, {
        status: 'complete',
        processed: 100,
        runTotal: 100,
        skippedPages: 0,
        ...ALL_COVERED,
      });
      await waitFor(() => expect(mocks.apiv3Get).toHaveBeenCalledTimes(2));
      await act(() => Promise.resolve());

      expect(screen.getByTestId('backfill-progress')).toHaveTextContent(
        '"percent":100',
      );
      expect(screen.getByTestId('backfill-status')).toHaveTextContent(
        `${K}.all`,
      );
    });

    it('shows no bar once a run over skipped pages completes while backlinks are not built', async () => {
      serveOnceThenHang(RUNNING);
      renderAdmin();
      await screen.findByTestId('backfill-progress');

      emitProgress(socket, {
        status: 'complete',
        processed: 100,
        runTotal: 100,
        skippedPages: 0,
        ...NOT_COVERED,
      });

      expect(screen.getByTestId('backfill-status')).toHaveTextContent(
        `${K}.not_started`,
      );
      expect(screen.queryByTestId('backfill-progress')).not.toBeInTheDocument();
    });

    it('does not claim every page when the completed run skipped some', async () => {
      serveOnceThenHang(RUNNING);
      renderAdmin();
      await screen.findByTestId('backfill-progress');

      emitProgress(socket, {
        status: 'complete',
        processed: 100,
        runTotal: 100,
        skippedPages: 2,
        ...ALL_COVERED,
      });

      expect(screen.getByTestId('backfill-status')).toHaveTextContent(
        `${K}.completed`,
      );
      expect(screen.getByTestId('backfill-not-indexed')).toHaveTextContent(
        '"pages":2',
      );
    });

    it('leaves out the not-included count until it is read for the new coverage', async () => {
      serveOnceThenHang(
        stateOf({
          status: 'running',
          processed: 10,
          runTotal: 100,
          coverage: 'partial',
          coveredSince: '2026-05-01T12:00:00.000Z',
          notIncludedCount: 321,
        }),
      );
      renderAdmin();
      await screen.findByTestId('backfill-progress');

      emitProgress(socket, {
        status: 'complete',
        processed: 100,
        runTotal: 100,
        skippedPages: 0,
        coverage: 'partial',
        coveredSince: COVERED_SINCE,
        completedAt: COMPLETED_AT,
      });

      const status = screen.getByTestId('backfill-status');
      expect(status).toHaveTextContent('2026-03-01');
      expect(status).not.toHaveTextContent(`${K}.not_built`);
    });

    // The event carries no page counts, so the state is read again.
    it('reads the job state again on the event that ends a run, so a completed run shows its page counts', async () => {
      mocks.apiv3Get
        .mockResolvedValueOnce(respondWith(RUNNING))
        .mockResolvedValue(
          respondWith(
            stateOf({
              status: 'complete',
              coverage: 'all',
              completedAt: COMPLETED_AT,
              processed: 100,
              runTotal: 100,
              notIndexed: notIndexedOf(7),
            }),
          ),
        );
      renderAdmin();
      await screen.findByTestId('backfill-progress');

      emitProgress(socket, {
        status: 'complete',
        processed: 100,
        runTotal: 100,
        skippedPages: 0,
        ...ALL_COVERED,
      });

      await waitFor(() =>
        expect(screen.getByTestId('backfill-not-indexed')).toHaveTextContent(
          '"pages":7',
        ),
      );
    });

    it("does not read the job state again on a checkpoint's progress event", async () => {
      mocks.apiv3Get.mockResolvedValue(respondWith(RUNNING));
      renderAdmin();
      await screen.findByTestId('backfill-progress');
      const readsBefore = mocks.apiv3Get.mock.calls.length;

      emitProgress(socket, {
        status: 'running',
        processed: 50,
        runTotal: 100,
        skippedPages: 0,
      });
      await act(() => Promise.resolve());

      expect(screen.getByTestId('backfill-progress')).toHaveTextContent(
        '"processed":50',
      );
      expect(mocks.apiv3Get).toHaveBeenCalledTimes(readsBefore);
    });

    // A failing run emits nothing, so an active run is re-read on an interval.
    it('notices a run that failed without an event', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      mocks.apiv3Get
        .mockResolvedValueOnce(respondWith(RUNNING))
        .mockResolvedValue(
          respondWith(
            stateOf({ status: 'failed', lastError: 'db down', retryAt: null }),
          ),
        );
      renderAdmin();
      await screen.findByTestId('backfill-progress');

      await act(() => vi.advanceTimersByTimeAsync(30_000));

      await waitFor(() =>
        expect(screen.getByTestId('backfill-status')).toHaveTextContent(
          'db down',
        ),
      );
    });

    // The retry is claimed by the poll, and a retry that fails again emits nothing either.
    it('notices a retry that failed again without an event', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      mocks.apiv3Get
        .mockResolvedValueOnce(
          respondWith(
            stateOf({
              status: 'failed',
              lastError: 'connection lost',
              failedAttempts: 1,
              retryAt: RETRY_AT,
            }),
          ),
        )
        .mockResolvedValue(
          respondWith(
            stateOf({
              status: 'failed',
              lastError: 'db down',
              failedAttempts: 2,
              retryAt: COMPLETED_AT,
            }),
          ),
        );
      renderAdmin();
      await screen.findByTestId('backfill-status');

      await act(() => vi.advanceTimersByTimeAsync(30_000));

      await waitFor(() =>
        expect(screen.getByTestId('backfill-status')).toHaveTextContent(
          '"attempt":2',
        ),
      );
      expect(screen.getByTestId('backfill-status')).toHaveTextContent(
        'db down',
      );
    });

    it('keeps showing the run and Stop when a re-read fails', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      mocks.apiv3Get
        .mockResolvedValueOnce(respondWith(RUNNING))
        .mockRejectedValue([{ message: 'timeout' }]);
      renderAdmin();
      await screen.findByTestId('backfill-progress');
      const readsBefore = mocks.apiv3Get.mock.calls.length;

      await act(() => vi.advanceTimersByTimeAsync(30_000));
      await waitFor(() =>
        expect(mocks.apiv3Get.mock.calls.length).toBeGreaterThan(readsBefore),
      );
      await act(() => Promise.resolve());

      expect(screen.getByTestId('backfill-progress')).toHaveTextContent(
        '"processed":10',
      );
      expect(button(STOP)).toBeEnabled();
      expect(
        screen.queryByText(`${K}.failed_to_fetch`),
      ).not.toBeInTheDocument();
    });

    it('stops following progress once unmounted', async () => {
      mocks.apiv3Get.mockResolvedValue(respondWith(RUNNING));
      const { unmount } = renderAdmin();
      await screen.findByTestId('backfill-progress');
      const readsBefore = mocks.apiv3Get.mock.calls.length;

      unmount();
      emitProgress(socket, {
        status: 'complete',
        processed: 100,
        runTotal: 100,
        skippedPages: 0,
        ...ALL_COVERED,
      });
      await act(() => Promise.resolve());

      // A run's ending re-reads the state while mounted; nothing reads it after unmount.
      expect(mocks.apiv3Get).toHaveBeenCalledTimes(readsBefore);
    });
  });

  describe('controls', () => {
    it('starts a run over the newest N pages and shows it running', async () => {
      const user = userEvent.setup();
      mocks.apiv3Get.mockResolvedValue(respondWith(stateOf()));
      mocks.apiv3Post.mockResolvedValue(
        respondWith(jobStateOf({ status: 'requested' })),
      );
      renderAdmin();
      await screen.findByTestId('backfill-status');

      await user.click(screen.getByLabelText(`${K}.scope_max_pages`));
      await user.type(screen.getByLabelText(`${K}.max_pages_label`), '500');
      await user.click(screen.getByRole('button', { name: START }));

      expect(mocks.apiv3Post).toHaveBeenCalledWith(
        '/backlinks-backfill/start',
        { kind: 'maxPages', maxPages: 500 },
      );
      await waitFor(() => expect(button(START)).toBeDisabled());
      expect(button(STOP)).toBeEnabled();
    });

    it('starts a run over all pages by default', async () => {
      const user = userEvent.setup();
      mocks.apiv3Get.mockResolvedValue(respondWith(stateOf()));
      mocks.apiv3Post.mockResolvedValue(
        respondWith(jobStateOf({ status: 'requested' })),
      );
      renderAdmin();
      await screen.findByTestId('backfill-status');

      await user.click(screen.getByRole('button', { name: START }));

      expect(mocks.apiv3Post).toHaveBeenCalledWith(
        '/backlinks-backfill/start',
        { kind: 'all' },
      );
    });

    it('explains, on the page count field, that N counts from the newest page', async () => {
      mocks.apiv3Get.mockResolvedValue(respondWith(stateOf()));
      renderAdmin();
      await screen.findByTestId('backfill-status');

      expect(
        screen.getByLabelText(`${K}.max_pages_label`),
      ).toHaveAccessibleDescription(`${K}.max_pages_hint`);
    });

    it('does not send an invalid scope, and says why', async () => {
      const user = userEvent.setup();
      mocks.apiv3Get.mockResolvedValue(respondWith(stateOf()));
      renderAdmin();
      await screen.findByTestId('backfill-status');

      await user.click(screen.getByLabelText(`${K}.scope_max_pages`));
      await user.type(screen.getByLabelText(`${K}.max_pages_label`), '0');
      await user.click(screen.getByRole('button', { name: START }));

      expect(mocks.apiv3Post).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toHaveTextContent(
        `${K}.invalid_max_pages`,
      );
    });

    it("shows the server's refusal with the toastr", async () => {
      const user = userEvent.setup();
      const refusal = [{ message: 'busy', code: 'backfill_run_active' }];
      mocks.apiv3Get.mockResolvedValue(respondWith(stateOf()));
      mocks.apiv3Post.mockRejectedValue(refusal);
      renderAdmin();
      await screen.findByTestId('backfill-status');

      await user.click(screen.getByRole('button', { name: START }));

      await waitFor(() =>
        expect(mocks.toastError).toHaveBeenCalledWith(refusal),
      );
    });

    it('asks a running run to stop and shows "Stopping…" at once', async () => {
      const user = userEvent.setup();
      serveOnceThenHang(RUNNING);
      mocks.apiv3Post.mockResolvedValue(
        respondWith(
          jobStateOf({
            status: 'running',
            processed: 10,
            runTotal: 100,
            stopRequested: true,
          }),
        ),
      );
      renderAdmin();
      await screen.findByTestId('backfill-progress');

      await user.click(screen.getByRole('button', { name: STOP }));

      expect(mocks.apiv3Post).toHaveBeenCalledWith('/backlinks-backfill/stop');
      await waitFor(() =>
        expect(screen.getByTestId('backfill-status')).toHaveTextContent(
          `${K}.stopping`,
        ),
      );
    });

    it('keeps the not-included count when a command answers without it', async () => {
      const user = userEvent.setup();
      const partial = {
        coverage: 'partial' as const,
        coveredSince: COVERED_SINCE,
      };
      serveOnceThenHang(
        stateOf({ status: 'requested', ...partial, notIncludedCount: 321 }),
      );
      // Cancelling a new run's request returns the job to rest, so the coverage line shows again.
      mocks.apiv3Post.mockResolvedValue(
        respondWith(jobStateOf({ status: 'idle', ...partial })),
      );
      renderAdmin();
      await screen.findByTestId('backfill-status');

      await user.click(screen.getByRole('button', { name: STOP }));

      await waitFor(() =>
        expect(screen.getByTestId('backfill-status')).toHaveTextContent(
          `${K}.partial`,
        ),
      );
      const [, notIncluded] = within(
        screen.getByTestId('backfill-status'),
      ).getAllByRole('definition');
      expect(notIncluded).toHaveTextContent('"pages":321');
    });

    it('resumes a stopped run', async () => {
      const user = userEvent.setup();
      mocks.apiv3Get.mockResolvedValue(
        respondWith(
          stateOf({ status: 'stopped', processed: 40, runTotal: 100 }),
        ),
      );
      mocks.apiv3Post.mockResolvedValue(
        respondWith(
          jobStateOf({ status: 'requested', processed: 40, runTotal: 100 }),
        ),
      );
      renderAdmin();
      await screen.findByTestId('backfill-status');

      await user.click(screen.getByRole('button', { name: RESUME }));

      expect(mocks.apiv3Post).toHaveBeenCalledWith(
        '/backlinks-backfill/resume',
      );
      await waitFor(() => expect(button(STOP)).toBeEnabled());
      expect(
        within(screen.getByTestId('backfill-progress')).getByText(
          /"processed":40/,
        ),
      ).toBeInTheDocument();
    });
  });

  // design.md, "Admin settings (what the admin sees)", the rows on recorded skipped pages.
  describe('skipped pages (requirements 4.8, 4.12-4.14)', () => {
    const ALL = {
      status: 'complete',
      coverage: 'all',
      completedAt: COMPLETED_AT,
    } as const;

    it.each<[string, Partial<BacklinksBackfillState>]>([
      ['not started', {}],
      ['failed with no retry due', { status: 'failed', failedAttempts: 4 }],
      ['stopped', { status: 'stopped', processed: 40, runTotal: 100 }],
      [
        'partial',
        {
          status: 'complete',
          coverage: 'partial',
          coveredSince: COVERED_SINCE,
        },
      ],
      ['all', ALL],
    ])('at rest, %s: says how many pages are not indexed and offers Start for skipped pages', async (_label, overrides) => {
      mocks.apiv3Get.mockResolvedValue(
        respondWith(stateOf({ ...overrides, notIndexed: notIndexedOf(7) })),
      );

      renderAdmin();

      expect(
        await screen.findByTestId('backfill-not-indexed'),
      ).toHaveTextContent('"pages":7');
      expect(button(START_SKIPPED)).toBeEnabled();
      expect(button(CLEAR_SKIPPED)).not.toBeInTheDocument();
    });

    it('at coverage all with pages not indexed: does not claim every page, shows the completion time, and offers no date scope', async () => {
      mocks.apiv3Get.mockResolvedValue(
        respondWith(stateOf({ ...ALL, notIndexed: notIndexedOf(2) })),
      );

      renderAdmin();

      const status = await screen.findByTestId('backfill-status');
      expect(status).toHaveTextContent(`${K}.completed`);
      expect(status).toHaveTextContent('2026-03-03');
      expect(status.textContent).not.toMatch(/\.all\b/);
      expect(button(START)).not.toBeInTheDocument();
      expect(screen.queryByLabelText(`${K}.scope_all`)).not.toBeInTheDocument();
      expect(button(START_SKIPPED)).toBeEnabled();
    });

    it('shows the not-indexed line while a run is active, with no control for skipped pages', async () => {
      mocks.apiv3Get.mockResolvedValue(
        respondWith({ ...RUNNING, notIndexed: notIndexedOf(4, 1) }),
      );

      renderAdmin();

      expect(
        await screen.findByTestId('backfill-not-indexed'),
      ).toHaveTextContent('"pages":4');
      expect(button(START_SKIPPED)).not.toBeInTheDocument();
      expect(button(CLEAR_SKIPPED)).not.toBeInTheDocument();
    });

    it('shows the not-indexed line while a retry is due, with no control for skipped pages', async () => {
      mocks.apiv3Get.mockResolvedValue(
        respondWith(
          stateOf({
            status: 'failed',
            lastError: 'connection lost',
            failedAttempts: 1,
            retryAt: RETRY_AT,
            notIndexed: notIndexedOf(4, 1),
          }),
        ),
      );

      renderAdmin();

      expect(
        await screen.findByTestId('backfill-not-indexed'),
      ).toHaveTextContent('"pages":4');
      expect(button(START_SKIPPED)).not.toBeInTheDocument();
      expect(button(STOP)).toBeEnabled();
    });

    it('shows neither the line nor a control when no skipped page is recorded', async () => {
      mocks.apiv3Get.mockResolvedValue(respondWith(stateOf()));

      renderAdmin();

      await screen.findByTestId('backfill-status');
      expect(
        screen.queryByTestId('backfill-not-indexed'),
      ).not.toBeInTheDocument();
      expect(button(START_SKIPPED)).not.toBeInTheDocument();
      expect(button(CLEAR_SKIPPED)).not.toBeInTheDocument();
    });

    describe('the opt-in for pages over the size limit', () => {
      it('is offered only while an over_cap entry is not done, with its limit and help text', async () => {
        mocks.apiv3Get.mockResolvedValue(
          respondWith(stateOf({ notIndexed: notIndexedOf(3, 1) })),
        );

        renderAdmin();

        const box = await screen.findByRole('checkbox', {
          name: new RegExp(`${K}.ignore_size_cap `),
        });
        expect(box).not.toBeChecked();
        expect(box).toHaveAccessibleName(/"max":100/);
        expect(box).toHaveAccessibleDescription(`${K}.ignore_size_cap_hint`);
      });

      it('is not offered when no over_cap entry is left', async () => {
        mocks.apiv3Get.mockResolvedValue(
          respondWith(stateOf({ notIndexed: notIndexedOf(3, 0) })),
        );

        renderAdmin();

        await screen.findByRole('button', { name: START_SKIPPED });
        expect(ignoreSizeCapBox()).not.toBeInTheDocument();
      });

      it('starts the run without it by default', async () => {
        const user = userEvent.setup();
        mocks.apiv3Get.mockResolvedValue(
          respondWith(stateOf({ notIndexed: notIndexedOf(3, 1) })),
        );
        mocks.apiv3Post.mockResolvedValue(
          respondWith(jobStateOf({ status: 'requested' })),
        );
        renderAdmin();

        await user.click(
          await screen.findByRole('button', { name: START_SKIPPED }),
        );

        expect(mocks.apiv3Post).toHaveBeenCalledWith(
          '/backlinks-backfill/start',
          { kind: 'skipped', ignoreSizeCap: false },
        );
      });

      it('starts the run with it once ticked', async () => {
        const user = userEvent.setup();
        mocks.apiv3Get.mockResolvedValue(
          respondWith(stateOf({ notIndexed: notIndexedOf(3, 1) })),
        );
        mocks.apiv3Post.mockResolvedValue(
          respondWith(jobStateOf({ status: 'requested' })),
        );
        renderAdmin();

        await user.click(
          await screen.findByRole('checkbox', {
            name: new RegExp(`${K}.ignore_size_cap `),
          }),
        );
        await user.click(screen.getByRole('button', { name: START_SKIPPED }));

        expect(mocks.apiv3Post).toHaveBeenCalledWith(
          '/backlinks-backfill/start',
          { kind: 'skipped', ignoreSizeCap: true },
        );
      });

      it('is not sent once the last over_cap entry is gone, even if ticked while it was offered', async () => {
        const user = userEvent.setup();
        mocks.apiv3Get
          .mockResolvedValueOnce(
            respondWith(stateOf({ notIndexed: notIndexedOf(3, 1) })),
          )
          .mockResolvedValue(
            respondWith(stateOf({ notIndexed: notIndexedOf(2, 0) })),
          );
        mocks.apiv3Post.mockResolvedValue(
          respondWith(jobStateOf({ status: 'requested' })),
        );
        renderAdmin();
        await user.click(
          await screen.findByRole('checkbox', {
            name: new RegExp(`${K}.ignore_size_cap `),
          }),
        );

        emitProgress(socket, {
          status: 'complete',
          processed: 1,
          runTotal: 1,
          skippedPages: 0,
          ...NOT_COVERED,
        });
        await waitFor(() => expect(ignoreSizeCapBox()).not.toBeInTheDocument());
        await user.click(screen.getByRole('button', { name: START_SKIPPED }));

        expect(mocks.apiv3Post).toHaveBeenCalledWith(
          '/backlinks-backfill/start',
          { kind: 'skipped', ignoreSizeCap: false },
        );
      });
    });

    it('disables the control while its request is in flight', async () => {
      const user = userEvent.setup();
      mocks.apiv3Get.mockResolvedValue(
        respondWith(stateOf({ notIndexed: notIndexedOf(3, 1) })),
      );
      mocks.apiv3Post.mockReturnValue(new Promise(() => {}));
      renderAdmin();

      await user.click(
        await screen.findByRole('button', { name: START_SKIPPED }),
      );

      expect(button(START_SKIPPED)).toBeDisabled();
    });

    describe('clearing the records of pages indexed since', () => {
      it('is offered, instead of Start for skipped pages, when every recorded entry is done', async () => {
        mocks.apiv3Get.mockResolvedValue(
          respondWith(stateOf({ notIndexed: notIndexedOf(0) })),
        );

        renderAdmin();

        expect(
          await screen.findByRole('button', { name: CLEAR_SKIPPED }),
        ).toBeEnabled();
        expect(button(START_SKIPPED)).not.toBeInTheDocument();
        expect(ignoreSizeCapBox()).not.toBeInTheDocument();
        expect(
          screen.queryByTestId('backfill-not-indexed'),
        ).not.toBeInTheDocument();
      });

      it('is not offered beside Resume', async () => {
        mocks.apiv3Get.mockResolvedValue(
          respondWith(
            stateOf({
              status: 'stopped',
              processed: 40,
              runTotal: 100,
              notIndexed: notIndexedOf(0),
            }),
          ),
        );

        renderAdmin();

        expect(
          await screen.findByRole('button', { name: RESUME }),
        ).toBeEnabled();
        expect(button(CLEAR_SKIPPED)).not.toBeInTheDocument();
      });

      it('keeps the line for all pages at coverage all', async () => {
        mocks.apiv3Get.mockResolvedValue(
          respondWith(stateOf({ ...ALL, notIndexed: notIndexedOf(0) })),
        );

        renderAdmin();

        expect(
          await screen.findByRole('button', { name: CLEAR_SKIPPED }),
        ).toBeEnabled();
        expect(screen.getByTestId('backfill-status')).toHaveTextContent(
          `${K}.all `,
        );
        expect(button(START)).not.toBeInTheDocument();
      });

      it('starts a run over skipped pages without the opt-in', async () => {
        const user = userEvent.setup();
        mocks.apiv3Get.mockResolvedValue(
          respondWith(stateOf({ notIndexed: notIndexedOf(0) })),
        );
        mocks.apiv3Post.mockResolvedValue(
          respondWith(jobStateOf({ status: 'requested' })),
        );
        renderAdmin();

        await user.click(
          await screen.findByRole('button', { name: CLEAR_SKIPPED }),
        );

        expect(mocks.apiv3Post).toHaveBeenCalledWith(
          '/backlinks-backfill/start',
          { kind: 'skipped', ignoreSizeCap: false },
        );
      });
    });

    describe('after a command answers without the page counts', () => {
      const counts = { notIndexed: notIndexedOf(5, 2) };

      it('keeps the not-indexed line after Start', async () => {
        const user = userEvent.setup();
        serveOnceThenHang(stateOf({ ...counts }));
        mocks.apiv3Post.mockResolvedValue(
          respondWith(jobStateOf({ status: 'requested' })),
        );
        renderAdmin();

        await user.click(
          await screen.findByRole('button', { name: START_SKIPPED }),
        );

        await waitFor(() => expect(button(STOP)).toBeEnabled());
        expect(screen.getByTestId('backfill-not-indexed')).toHaveTextContent(
          '"pages":5',
        );
      });

      it('keeps the not-indexed line after Stop', async () => {
        const user = userEvent.setup();
        serveOnceThenHang({ ...RUNNING, ...counts });
        mocks.apiv3Post.mockResolvedValue(
          respondWith(
            jobStateOf({
              status: 'running',
              processed: 10,
              runTotal: 100,
              stopRequested: true,
            }),
          ),
        );
        renderAdmin();
        await screen.findByTestId('backfill-progress');

        await user.click(screen.getByRole('button', { name: STOP }));

        await waitFor(() =>
          expect(screen.getByTestId('backfill-status')).toHaveTextContent(
            `${K}.stopping`,
          ),
        );
        expect(screen.getByTestId('backfill-not-indexed')).toHaveTextContent(
          '"pages":5',
        );
      });

      it('keeps the not-indexed line after Resume', async () => {
        const user = userEvent.setup();
        serveOnceThenHang(
          stateOf({
            status: 'stopped',
            processed: 40,
            runTotal: 100,
            ...counts,
          }),
        );
        mocks.apiv3Post.mockResolvedValue(
          respondWith(
            jobStateOf({ status: 'requested', processed: 40, runTotal: 100 }),
          ),
        );
        renderAdmin();

        await user.click(await screen.findByRole('button', { name: RESUME }));

        await waitFor(() => expect(button(STOP)).toBeEnabled());
        expect(screen.getByTestId('backfill-not-indexed')).toHaveTextContent(
          '"pages":5',
        );
      });
    });
  });
});
