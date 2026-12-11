import { randomUUID } from 'node:crypto';
import type {
  VaultInstruction,
  VaultReconcileRunView,
} from '@growi/core/dist/interfaces/vault';

import loggerFactory from '~/utils/logger';

const logger = loggerFactory('growi:vault:full-reconcile-scheduler');

const DEFAULT_INTERVAL_MS = 86_400_000;
const MAX_CHECK_DELAY_MS = 3_600_000;

/**
 * Asks vault-manager for a full reconcile once per interval, to repair any
 * change the notifications missed. Pages are never read here: vault-manager
 * reads and places them.
 *
 * The schedule lives in the database (the latest full run's start time), not
 * in this process: the timer only decides how often to check, so a restart
 * neither delays the next run nor makes several instances run more often.
 */
export interface FullReconcileScheduler {
  /** Checks now, then keeps checking. A second call replaces the first timer. */
  start(): void;
  /** Stops the timer and waits for a running check to finish. */
  stop(): Promise<void>;
}

export type FullReconcileSchedulerDeps = {
  isBootstrapDone: () => Promise<boolean>;
  /** A full reconcile instruction still waits for vault-manager. */
  isFullReconcilePending: () => Promise<boolean>;
  findLatestFullRun: () => Promise<Pick<
    VaultReconcileRunView,
    'status' | 'startedAt'
  > | null>;
  /** Resolves to false when the write failed (the failure is already logged). */
  writeInstruction: (instruction: VaultInstruction) => Promise<boolean>;
  intervalMs: number;
};

// A setting that is not a positive finite number would make the timer fire
// every millisecond or never.
const normalizeInterval = (rawIntervalMs: number): number =>
  Number.isFinite(rawIntervalMs) && rawIntervalMs > 0
    ? rawIntervalMs
    : DEFAULT_INTERVAL_MS;

/**
 * When the next full reconcile is due; null while none has ever run. Takes the
 * configured interval as is and applies the same default the scheduler uses, so
 * what the admin page shows is when the scheduler acts.
 */
export const computeNextDueAt = (
  latestFullRunStartedAt: Date | null,
  rawIntervalMs: number,
): Date | null =>
  latestFullRunStartedAt == null
    ? null
    : new Date(
        latestFullRunStartedAt.getTime() + normalizeInterval(rawIntervalMs),
      );

export function createFullReconcileScheduler(
  deps: FullReconcileSchedulerDeps,
): FullReconcileScheduler {
  const {
    isBootstrapDone,
    isFullReconcilePending,
    findLatestFullRun,
    writeInstruction,
  } = deps;

  const intervalMs = normalizeInterval(deps.intervalMs);
  const checkDelayMs = Math.min(intervalMs, MAX_CHECK_DELAY_MS);

  let intervalHandle: ReturnType<typeof setInterval> | null = null;
  let runningCheck: Promise<void> | null = null;

  async function check(): Promise<void> {
    if (!(await isBootstrapDone())) {
      return;
    }
    if (await isFullReconcilePending()) {
      return;
    }
    const latest = await findLatestFullRun();
    if (latest?.status === 'running') {
      return;
    }
    const dueAt = computeNextDueAt(latest?.startedAt ?? null, intervalMs);
    if (dueAt != null && dueAt.getTime() > Date.now()) {
      return;
    }
    const written = await writeInstruction({
      op: 'reconcile',
      payload: { runId: randomUUID(), scope: { kind: 'all' }, maxPages: null },
    });
    if (!written) {
      logger.warn('Could not write the full reconcile; retrying next check');
    }
  }

  const runCheck = () => {
    if (runningCheck != null) {
      return;
    }
    runningCheck = check()
      .catch((err) => {
        logger.warn({ err }, 'Full reconcile scheduler check failed');
      })
      .finally(() => {
        runningCheck = null;
      });
  };

  return {
    start() {
      if (intervalHandle != null) {
        clearInterval(intervalHandle);
      }
      intervalHandle = setInterval(runCheck, checkDelayMs);
      runCheck();
    },

    async stop() {
      if (intervalHandle != null) {
        clearInterval(intervalHandle);
        intervalHandle = null;
      }
      await runningCheck;
    },
  };
}
