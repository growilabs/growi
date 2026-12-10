/**
 * VaultMaintenanceScheduler
 *
 * Self-driving maintenance scheduler that keeps the bare repository and
 * namespace commit chains bounded without requiring external cron jobs,
 * k8s CronJob manifests, or systemd timers.
 *
 * Two independent maintenance tracks run on separate intervals:
 *
 * **Squash track** (checked every 5 minutes):
 *   For each namespace whose commit count (= vault_namespace_state.version)
 *   exceeds VAULT_SQUASH_COMMIT_THRESHOLD or whose last-squash age exceeds
 *   VAULT_SQUASH_AGE_HOURS, unless nothing was written since its only commit,
 *   the scheduler:
 *     1. Reads the current tree OID from the namespace HEAD commit.
 *     2. Creates a new squash commit with parents: [] (root commit).
 *     3. Atomically updates the namespace ref to the squash commit.
 *     4. Resets vault_namespace_state.version to 1 (the squash commit itself).
 *
 * **GC track** (evaluated on each squash-interval tick):
 *   When loose object count exceeds VAULT_GC_LOOSE_OBJECT_THRESHOLD or
 *   VAULT_GC_INTERVAL_HOURS have elapsed since the last gc, spawns
 *   `git gc --prune=2.weeks.ago` against the bare repository.
 *
 * Serialization with instruction processing:
 *   Each squash runs inside withNamespaceLock(), the same per-namespace lock
 *   VaultNamespaceBuilder holds while applying an instruction, and reads the
 *   namespace HEAD only once its turn comes. A tick waits for every squash
 *   it queued, and ticks never overlap, so a namespace is never queued twice.
 */

import * as childProcess from 'node:child_process';
import { loggerFactory } from '@growi/logger';

import { VaultNamespaceStateModel } from '../models/vault-namespace-state.js';
import { withNamespaceLock } from './vault-namespace-lock.js';
import * as VaultRepoStorage from './vault-repo-storage.js';

const logger = loggerFactory('growi:vault-manager:vault-maintenance-scheduler');

// ---------------------------------------------------------------------------
// Environment-variable thresholds (with defaults)
// ---------------------------------------------------------------------------

function getEnvInt(name: string, defaultValue: number): number {
  const raw = process.env[name];
  if (raw == null || raw.trim() === '') {
    return defaultValue;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isNaN(parsed) ? defaultValue : parsed;
}

function getEnvFloat(name: string, defaultValue: number): number {
  const raw = process.env[name];
  if (raw == null || raw.trim() === '') {
    return defaultValue;
  }
  const parsed = Number.parseFloat(raw);
  return Number.isNaN(parsed) ? defaultValue : parsed;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * Default interval between maintenance checks, in milliseconds.
 * Overridable via `VAULT_MAINTENANCE_TICK_MS` for integration tests so the
 * 5-minute production cadence does not bottleneck CI.
 */
const DEFAULT_CHECK_INTERVAL_MS = 5 * 60 * 1000;

function resolveCheckIntervalMs(): number {
  return getEnvInt('VAULT_MAINTENANCE_TICK_MS', DEFAULT_CHECK_INTERVAL_MS);
}

/** Default maximum commit count before a namespace is squashed. */
const DEFAULT_SQUASH_COMMIT_THRESHOLD = 1000;

/** Default maximum hours since last squash before forcing another squash. */
const DEFAULT_SQUASH_AGE_HOURS = 1;

/** Default maximum loose object count before triggering git gc. */
const DEFAULT_GC_LOOSE_OBJECT_THRESHOLD = 50_000;

/** Default hours between git gc runs. */
const DEFAULT_GC_INTERVAL_HOURS = 24;

/** Bot identity used for squash commit author / committer metadata. */
const VAULT_BOT = {
  name: 'GROWI Vault Bot',
  email: 'vault-bot@growi.internal',
} as const;

/** Ref path pattern for a namespace HEAD. */
function nsRef(namespace: string): string {
  return `refs/namespaces/${namespace}/refs/heads/main`;
}

// ---------------------------------------------------------------------------
// GC result type
// ---------------------------------------------------------------------------

/**
 * Result returned by triggerGc(), containing object counts and timing.
 */
export interface GcResult {
  /** Loose object count before gc. */
  readonly looseObjectCountBefore: number;
  /** Loose object count after gc (may be lower due to packing/pruning). */
  readonly looseObjectCountAfter: number;
  /** Wall-clock elapsed time in milliseconds. */
  readonly elapsedMs: number;
}

// ---------------------------------------------------------------------------
// Public interface
// ---------------------------------------------------------------------------

export interface VaultMaintenanceScheduler {
  /** Starts the periodic maintenance interval. */
  start(): void;
  /** Stops the periodic maintenance interval. */
  stop(): void;
  /** Returns the timestamp of the last successful squash, or null. */
  getLastSquashAt(): Date | null;
  /** Returns the timestamp of the last successful git gc, or null. */
  getLastGcAt(): Date | null;
  /**
   * Manually triggers a git gc run regardless of thresholds.
   * Returns before/after loose object counts and elapsed time.
   */
  triggerGc(): Promise<GcResult>;
}

// ---------------------------------------------------------------------------
// git helpers
// ---------------------------------------------------------------------------

/**
 * Parses the first line of `git count-objects` output.
 * Expected format: "<n> objects, <size> kilobytes"
 */
function parseCountObjects(stdout: string): number {
  const match = stdout.match(/^(\d+)\s+objects/m);
  if (match == null) {
    throw new Error(
      `Unexpected git count-objects output: ${stdout.slice(0, 200)}`,
    );
  }
  return Number.parseInt(match[1], 10);
}

/**
 * Runs `git count-objects` and returns the loose object count.
 * Uses a manual promise wrapper so that vi.mock('node:child_process') works
 * correctly in tests (avoids util.promisify binding issues).
 */
function getLooseObjectCount(repoPath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    childProcess.execFile(
      'git',
      ['--git-dir', repoPath, 'count-objects'],
      (err, stdout) => {
        if (err != null) {
          reject(err);
          return;
        }
        try {
          resolve(parseCountObjects(stdout));
        } catch (parseErr) {
          reject(parseErr);
        }
      },
    );
  });
}

/**
 * Runs `git gc --prune=2.weeks.ago` in the bare repository.
 * Uses a manual promise wrapper for the same vi.mock compatibility reason.
 */
function runGitGc(repoPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    childProcess.execFile(
      'git',
      // Refs must stay loose (see design.md, VaultMaintenanceScheduler).
      [
        '-c',
        'gc.packRefs=false',
        '--git-dir',
        repoPath,
        'gc',
        '--prune=2.weeks.ago',
      ],
      (err) => {
        if (err != null) {
          reject(err);
          return;
        }
        resolve();
      },
    );
  });
}

/**
 * Reads the tree OID from a commit OID via isomorphic-git readCommit.
 * Uses the VaultRepoStorage.readTree peeling behaviour — readTree accepts
 * a commit OID and peels to the root tree.  We need the tree OID itself,
 * so we read the tree then write it back to obtain its OID.
 */
async function getTreeOidFromCommit(commitOid: string): Promise<string> {
  // readTree peels the commit and returns its tree entries.
  const entries = await VaultRepoStorage.readTree(commitOid);
  // Writing the same entries back yields the OID of the existing tree.
  return VaultRepoStorage.writeTree(entries);
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Creates a VaultMaintenanceScheduler instance.
 *
 * Call `start()` to begin the 5-minute maintenance loop.
 * Call `stop()` to clear the interval and halt future ticks.
 */
export function createVaultMaintenanceScheduler(): VaultMaintenanceScheduler {
  let intervalHandle: ReturnType<typeof setInterval> | null = null;

  // In-memory timestamps (reset on process restart per requirement 6.6).
  let lastSquashAt: Date | null = null;
  let lastGcAt: Date | null = null;

  let tickInProgress = false;

  // ---------------------------------------------------------------------------
  // Squash logic
  // ---------------------------------------------------------------------------

  /**
   * Squashes the commit history of a single namespace.
   * Must run inside withNamespaceLock() for that namespace.
   *
   * Steps:
   *  1. Read the current HEAD commit OID; stop when the state already
   *     records it as the namespace's only commit.
   *  2. Peel the commit to obtain its root tree OID.
   *  3. Write a new root commit (parents: []) with the same tree.
   *  4. Atomically update the namespace ref.
   *  5. Reset vault_namespace_state.version to 1 (the squash commit).
   */
  async function squashNamespace(
    namespace: string,
    recorded: { readonly commitOid: string; readonly version: number },
  ): Promise<void> {
    const currentCommitOid = await VaultRepoStorage.readRef(nsRef(namespace));
    if (currentCommitOid == null) {
      // The ref was deleted (reset-all) while this squash was queued;
      // writing it back would resurrect the namespace.
      return;
    }

    // Squashing again would only change the commit OID and make every view
    // that includes this namespace recompose (see design.md,
    // VaultMaintenanceScheduler, for why the state is enough to tell).
    if (recorded.version === 1 && recorded.commitOid === currentCommitOid) {
      return;
    }

    // Obtain the root tree OID from the current HEAD commit.
    const treeOid = await getTreeOidFromCommit(currentCommitOid);

    const now = Math.floor(Date.now() / 1000);
    const squashedOid = await VaultRepoStorage.writeCommit({
      tree: treeOid,
      parents: [], // root commit — drops the entire history
      message: `vault: squash ${namespace}`,
      author: { ...VAULT_BOT, timestamp: now },
      committer: { ...VAULT_BOT, timestamp: now },
    });

    // Atomically update the namespace ref to the squash commit.
    await VaultRepoStorage.updateRef(nsRef(namespace), squashedOid);

    // Reset the version counter so VaultViewComposer sees a change signal.
    // The squash commit itself counts as version 1.
    await VaultNamespaceStateModel.findOneAndUpdate(
      { namespace },
      { $set: { commitOid: squashedOid, version: 1, updatedAt: new Date() } },
      { upsert: true, new: true, runValidators: true },
    );

    lastSquashAt = new Date();
  }

  /**
   * Iterates all namespace state documents and squashes any namespace that
   * exceeds the commit-count or age threshold.
   *
   * Eligible namespaces are squashed concurrently because each namespace
   * holds its own independent git ref and DB document.
   */
  async function runSquashCheck(): Promise<void> {
    // Every squash would fail the same way; fail the check once instead of
    // once per namespace on every tick.
    await VaultRepoStorage.assertRefsReadable();

    const squashCommitThreshold = getEnvInt(
      'VAULT_SQUASH_COMMIT_THRESHOLD',
      DEFAULT_SQUASH_COMMIT_THRESHOLD,
    );
    const squashAgeHours = getEnvFloat(
      'VAULT_SQUASH_AGE_HOURS',
      DEFAULT_SQUASH_AGE_HOURS,
    );
    const squashAgeMs = squashAgeHours * 60 * 60 * 1000;
    const now = Date.now();

    // Load all namespace state documents in one query.
    const allStates = await VaultNamespaceStateModel.find(
      {},
      { namespace: 1, commitOid: 1, version: 1, updatedAt: 1 },
    )
      .lean()
      .exec();

    const candidates = allStates.filter((state) => {
      const exceedsCommitThreshold = state.version > squashCommitThreshold;
      const ageMs = now - state.updatedAt.getTime();
      const exceedsAge = ageMs > squashAgeMs;
      return exceedsCommitThreshold || exceedsAge;
    });

    // Errors are non-fatal per namespace; wait for every squash to settle.
    const results = await Promise.allSettled(
      candidates.map(({ namespace, commitOid, version }) =>
        withNamespaceLock([namespace], () =>
          squashNamespace(namespace, { commitOid, version }),
        ),
      ),
    );
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        logger.error(
          { err: result.reason, namespace: candidates[index].namespace },
          'squash failed',
        );
      }
    });
  }

  // ---------------------------------------------------------------------------
  // GC logic
  // ---------------------------------------------------------------------------

  /**
   * Runs git gc and returns before/after loose object counts and timing.
   *
   * @param knownLooseCountBefore - Pre-fetched loose object count to use as the
   *   "before" measurement, avoiding a redundant count-objects call when the
   *   check that triggered gc already fetched the count.  When null, a fresh
   *   count-objects is issued.
   */
  async function executeGc(knownLooseCountBefore?: number): Promise<GcResult> {
    const repoPath = VaultRepoStorage.getRepoPath();
    const startMs = Date.now();

    const looseObjectCountBefore =
      knownLooseCountBefore ?? (await getLooseObjectCount(repoPath));
    try {
      await runGitGc(repoPath);
    } finally {
      // The reader's git keeps the packs gc replaced mapped until it exits;
      // a gc that failed partway may already have replaced some.
      VaultRepoStorage.releaseObjectReader();
    }
    const looseObjectCountAfter = await getLooseObjectCount(repoPath);

    const elapsedMs = Date.now() - startMs;
    lastGcAt = new Date();

    return { looseObjectCountBefore, looseObjectCountAfter, elapsedMs };
  }

  /**
   * Evaluates GC thresholds and spawns git gc when conditions are met.
   *
   * Triggers when:
   *   - loose object count > VAULT_GC_LOOSE_OBJECT_THRESHOLD, OR
   *   - gc has run before AND time since last gc > VAULT_GC_INTERVAL_HOURS.
   *
   * The interval check is skipped when gc has never run (lastGcAt is null)
   * because there is no meaningful baseline age to compare against.
   */
  async function runGcCheck(): Promise<void> {
    const gcLooseObjectThreshold = getEnvInt(
      'VAULT_GC_LOOSE_OBJECT_THRESHOLD',
      DEFAULT_GC_LOOSE_OBJECT_THRESHOLD,
    );
    const gcIntervalHours = getEnvFloat(
      'VAULT_GC_INTERVAL_HOURS',
      DEFAULT_GC_INTERVAL_HOURS,
    );
    const gcIntervalMs = gcIntervalHours * 60 * 60 * 1000;
    const now = Date.now();

    // Fetch the current loose object count once; reuse it as the "before"
    // value if gc is triggered, avoiding a second count-objects invocation.
    const repoPath = VaultRepoStorage.getRepoPath();
    const looseCount = await getLooseObjectCount(repoPath);

    const exceedsLooseThreshold = looseCount > gcLooseObjectThreshold;

    // Elapsed-time trigger only applies when gc has run at least once before.
    const exceedsInterval =
      lastGcAt != null && now - lastGcAt.getTime() > gcIntervalMs;

    if (!exceedsLooseThreshold && !exceedsInterval) {
      return;
    }

    // Pass the already-fetched count to avoid a redundant count-objects call.
    await executeGc(looseCount);
  }

  // ---------------------------------------------------------------------------
  // Main tick
  // ---------------------------------------------------------------------------

  /**
   * Single maintenance tick — squash check followed by gc check.
   * Errors in one track are caught independently so the other can still run.
   */
  async function tick(): Promise<void> {
    // A squash can wait on a long instruction; never let ticks overlap.
    if (tickInProgress) {
      return;
    }
    tickInProgress = true;
    try {
      await runMaintenance();
    } finally {
      tickInProgress = false;
    }
  }

  async function runMaintenance(): Promise<void> {
    try {
      await runSquashCheck();
    } catch (err) {
      // Non-fatal; the next tick retries.
      logger.error({ err }, 'squash check failed');
    }

    try {
      await runGcCheck();
    } catch (err) {
      // Non-fatal; the next tick retries.
      logger.error({ err }, 'gc check failed');
    }
  }

  // ---------------------------------------------------------------------------
  // Public interface implementation
  // ---------------------------------------------------------------------------

  return {
    start(): void {
      if (intervalHandle != null) {
        // Already started — idempotent.
        return;
      }
      intervalHandle = setInterval(() => {
        // Fire-and-forget; errors are caught inside tick().
        tick().catch(() => {
          /* swallowed — tick handles its own error logging */
        });
      }, resolveCheckIntervalMs());
    },

    stop(): void {
      if (intervalHandle != null) {
        clearInterval(intervalHandle);
        intervalHandle = null;
      }
    },

    getLastSquashAt(): Date | null {
      return lastSquashAt;
    },

    getLastGcAt(): Date | null {
      return lastGcAt;
    },

    triggerGc(): Promise<GcResult> {
      return executeGc();
    },
  };
}
