import type { VaultInstructionModel } from '~/features/growi-vault/server/models/vault-instruction';
import type { VaultSyncStateModel } from '~/features/growi-vault/server/models/vault-sync-state';
import loggerFactory from '~/utils/logger';

import type { Admission, RenameGate, TakenOverChanges } from '../rename-gate';

const logger = loggerFactory('growi:vault:drift-detector');

/**
 * DriftDetector runs a periodic sweep over recently-updated pages and emits
 * bulk-upsert instructions so vault-manager can reconcile any drift that was
 * missed by the real-time change-stream dispatcher.
 *
 * Design principles (§Drift Detector v1 のスコープ縮退, §設計前提: Trash の責務分離):
 *   - NO trash filter — this layer is trash-agnostic. vault-manager applies
 *     isExcludedFromVault() at materialise time.
 *   - NO remove instructions — v1 scope only emits bulk-upsert.
 *   - Repairs go through the rename gate: pages it holds or reports gone are
 *     not written, and the others are written at the path it returns.
 *   - Hard-delete drift (pages removed from DB) is out of scope for v1.
 *   - Watermark is only advanced on a fully-successful tick; scope-out or
 *     errors leave it unchanged so the next tick retries the same window.
 */

export interface DriftDetector {
  /**
   * Start the periodic drift sweep interval.
   * Safe to call multiple times — a second call replaces the existing interval.
   */
  start(): void;

  /** Stop the interval so no further ticks fire. */
  stop(): void;

  /**
   * Internal: run a single sweep tick.
   * Exposed as a named property so tests can invoke it directly without
   * advancing fake timers.
   *
   * @internal
   */
  _tick(): Promise<void>;
}

export type DriftDetectorDeps = {
  /** Mongoose model for vault_sync_state — injected for testability. */
  vaultSyncState: Pick<VaultSyncStateModel, 'findOne' | 'updateOne'>;

  /** Mongoose model for vault_instructions — write-only from this module. */
  vaultInstruction: Pick<VaultInstructionModel, 'create'>;

  /**
   * Page Mongoose model — read-only query.
   * Typed as `any` to avoid coupling to the Page model's full type definition,
   * which lives outside the growi-vault feature boundary.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pageModel: any;

  /** Namespace mapper — pure query, no side effects. */
  namespaceMapper: {
    computePageNamespaces(page: unknown): { current: ReadonlyArray<string> };
  };

  /** Decides whether each repaired page may be written now, and at which path. */
  renameGate: Pick<
    RenameGate,
    'admitMany' | 'takeOverStuckChanges' | 'releaseTakenOver'
  >;

  /**
   * Maximum number of pages processed in a single tick.
   * If more pages are found, the tick is aborted (scope-out) and the watermark
   * is NOT advanced.
   *
   * Default: 10_000 (from app:vaultDriftMaxPagesPerTick config).
   */
  maxPagesPerTick: number;

  /**
   * Interval between drift sweep executions in milliseconds.
   * Default: 300_000 (5 minutes, from app:vaultDriftDetectionIntervalMs config).
   */
  intervalMs: number;

  /**
   * Optional audit log writer. When provided, vault.resilience.drift-* events
   * are emitted after each tick. Optional so that tests do not need to wire up
   * the full activityService.
   */
  createActivity?: (data: unknown) => Promise<unknown>;
};

// ---------------------------------------------------------------------------
// Audit action constants — mirrors activity.ts constants
// ---------------------------------------------------------------------------

const ACTION_DRIFT_SWEEP_STARTED = 'vault.resilience.drift-sweep-started';
const ACTION_DRIFT_DETECTED = 'vault.resilience.drift-detected';
const ACTION_DRIFT_REPAIRED = 'vault.resilience.drift-repaired';
const ACTION_DRIFT_SWEEP_OUT_OF_SCOPE =
  'vault.resilience.drift-sweep-out-of-scope';
const ACTION_DRIFT_SWEEP_FAILED = 'vault.resilience.drift-sweep-failed';

/**
 * Pages decided by one rename gate call right before they are written (see
 * growi-vault-resilience design.md, DriftDetector).
 */
const ADMIT_SLICE_SIZE = 100;

type SweepPage = {
  _id: unknown;
  path: string;
  updatedAt: Date;
  revision?: { toString(): string } | null;
};

/**
 * Factory that creates a DriftDetector with explicit dependency injection.
 */
export function createDriftDetector(deps: DriftDetectorDeps): DriftDetector {
  const {
    vaultSyncState,
    vaultInstruction,
    pageModel,
    namespaceMapper,
    renameGate,
    maxPagesPerTick,
    intervalMs,
    createActivity,
  } = deps;

  let intervalHandle: ReturnType<typeof setInterval> | null = null;

  /**
   * Emit an optional audit activity. Failures are swallowed — audit log write
   * errors must never disrupt the sweep itself.
   */
  async function emitActivity(
    action: string,
    details?: unknown,
  ): Promise<void> {
    if (createActivity == null) return;
    try {
      await createActivity({
        ip: undefined,
        endpoint: 'drift-detector',
        action,
        user: undefined,
        snapshot: {},
        details,
      });
    } catch {
      // Intentionally swallowed — audit failure must not break the sweep.
    }
  }

  /**
   * Releases the taken-over ids the tick settled: written, or with nothing to
   * write. A failure leaves them recorded, so the next tick writes them again,
   * which is harmless (see growi-vault-resilience design.md, DriftDetector).
   */
  async function releaseSettled(
    takenOver: TakenOverChanges,
    loadedIds: ReadonlySet<string>,
    settledIds: ReadonlySet<string>,
  ): Promise<void> {
    const releasable = takenOver.pageIds.filter(
      (id) => settledIds.has(id) || !loadedIds.has(id),
    );
    if (releasable.length === 0) return;
    try {
      await renameGate.releaseTakenOver({
        pageIds: releasable,
        renameIds: takenOver.renameIds,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.warn(
        { error: errMsg, count: releasable.length },
        'Drift sweep failed to release pages taken over from stopped renames',
      );
    }
  }

  async function tick(): Promise<void> {
    // ------------------------------------------------------------------
    // Step 1–2: Read state; skip if not done
    // ------------------------------------------------------------------
    const stateDoc = await vaultSyncState.findOne({ _id: 'singleton' }).lean();
    if (stateDoc == null || stateDoc.bootstrapState !== 'done') {
      return;
    }

    // ------------------------------------------------------------------
    // Step 3: Determine watermark
    // ------------------------------------------------------------------
    const watermark: Date =
      stateDoc.driftLastWatermark ??
      stateDoc.bootstrapCompletedAt ??
      new Date(0);

    await emitActivity(ACTION_DRIFT_SWEEP_STARTED, { watermark });

    // ------------------------------------------------------------------
    // Step 3b: Take over the pages held by stopped renames. A grant-only
    //          change leaves updatedAt alone, so the watermark query below
    //          never finds them.
    // ------------------------------------------------------------------
    let takenOver: TakenOverChanges;
    try {
      takenOver = await renameGate.takeOverStuckChanges();
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.warn({ error: errMsg }, 'Drift sweep take-over failed');
      await vaultSyncState.updateOne(
        { _id: 'singleton' },
        {
          $set: {
            driftLastError: `Taking over stopped renames failed: ${errMsg}`,
          },
        },
      );
      await emitActivity(ACTION_DRIFT_SWEEP_FAILED, { error: errMsg });
      return;
    }
    logger.debug(
      { count: takenOver.pageIds.length },
      'Drift sweep took over pages held by stopped renames',
    );

    // ------------------------------------------------------------------
    // Step 4: Query pages updated after watermark (fetch maxPagesPerTick+1 to
    //         detect scope-out without loading the whole collection)
    // ------------------------------------------------------------------
    let pages: SweepPage[];
    let takenOverPages: SweepPage[];
    try {
      pages = await pageModel
        .find({ updatedAt: { $gt: watermark } })
        .limit(maxPagesPerTick + 1)
        .lean();
      const selectedIds = new Set(pages.map((page) => String(page._id)));
      const unselectedIds = takenOver.pageIds.filter(
        (id) => !selectedIds.has(id),
      );
      takenOverPages =
        unselectedIds.length > 0
          ? await pageModel.find({ _id: { $in: unselectedIds } }).lean()
          : [];
    } catch (err) {
      // Query failure: record error, leave watermark unchanged
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.warn({ error: errMsg }, 'Drift sweep query failed');
      await vaultSyncState.updateOne(
        { _id: 'singleton' },
        { $set: { driftLastError: `Drift sweep query failed: ${errMsg}` } },
      );
      await emitActivity(ACTION_DRIFT_SWEEP_FAILED, { error: errMsg });
      return;
    }

    // ------------------------------------------------------------------
    // Step 5: Scope-out detection
    // ------------------------------------------------------------------
    if (pages.length > maxPagesPerTick) {
      const scopeOutMsg =
        `Drift sweep aborted: found more than ${maxPagesPerTick} pages updated since watermark ` +
        `(${watermark.toISOString()}). ` +
        'To resolve: (1) increase app:vaultDriftMaxPagesPerTick, or ' +
        '(2) trigger a full re-bootstrap via VAULT_BOOTSTRAP_ON_START=force.';

      logger.warn(scopeOutMsg);

      // Do not update watermark — next tick retries the same window
      await vaultSyncState.updateOne(
        { _id: 'singleton' },
        { $set: { driftLastError: scopeOutMsg } },
      );
      await emitActivity(ACTION_DRIFT_SWEEP_OUT_OF_SCOPE, {
        limit: maxPagesPerTick,
        sampledCount: pages.length,
      });
      return;
    }

    // Taken-over pages are repaired with the others but stay out of the
    // watermark, which only tracks what the updatedAt query selected.
    const sweepPages = [...pages, ...takenOverPages];
    const maxUpdatedAt = pages.reduce(
      (max, page) => (page.updatedAt > max ? page.updatedAt : max),
      watermark,
    );

    // ------------------------------------------------------------------
    // Step 6–7: Slice by slice, ask the rename gate which pages may be
    //           written and where, then emit bulk-upsert instructions per
    //           admitted page × namespace
    // ------------------------------------------------------------------
    let detectedCount = 0;
    let repairedCount = 0;
    // Pages written, or with nothing to write: a taken-over one may be released.
    const settledIds = new Set<string>();

    for (let start = 0; start < sweepPages.length; start += ADMIT_SLICE_SIZE) {
      const slice = sweepPages.slice(start, start + ADMIT_SLICE_SIZE);
      const candidates = slice
        .filter((page) => page.revision != null)
        .map((page) => ({ id: String(page._id), path: page.path }));

      let admissions: ReadonlyMap<string, Admission>;
      try {
        admissions =
          candidates.length > 0
            ? // biome-ignore lint/performance/noAwaitInLoops: each slice is decided right before its own writes
              await renameGate.admitMany(candidates)
            : new Map();
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        logger.warn({ error: errMsg }, 'Drift sweep rename gate failed');
        await vaultSyncState.updateOne(
          { _id: 'singleton' },
          { $set: { driftLastError: `Rename gate failed: ${errMsg}` } },
        );
        await emitActivity(ACTION_DRIFT_SWEEP_FAILED, { error: errMsg });
        return;
      }

      for (const page of slice) {
        let namespaces: ReadonlyArray<string>;
        try {
          const result = namespaceMapper.computePageNamespaces(page);
          namespaces = result.current;
        } catch (err) {
          // Mapper error: record and bail out without updating watermark
          const errMsg = err instanceof Error ? err.message : String(err);
          logger.warn(
            { pageId: String(page._id), error: errMsg },
            'Drift sweep namespace mapper failed',
          );
          await vaultSyncState.updateOne(
            { _id: 'singleton' },
            {
              $set: {
                driftLastError: `Namespace mapper failed for page ${String(page._id)}: ${errMsg}`,
              },
            },
          );
          await emitActivity(ACTION_DRIFT_SWEEP_FAILED, {
            pageId: String(page._id),
            error: errMsg,
          });
          return;
        }

        // Skip pages without a revision (e.g. auto-generated intermediate path
        // pages) — VaultInstruction.payload.entries[].revisionId is a required
        // field, so there is nothing valid to send, and there is no content to
        // sync anyway. Mirrors the same guard in bootstrap-runner.ts.
        const revision = page.revision;
        if (revision == null) {
          settledIds.add(String(page._id));
          continue;
        }

        // A held page stays recorded on its rename, which writes it when it
        // finishes, so the watermark may still move past it.
        const admission = admissions.get(String(page._id));
        if (admission == null) {
          continue;
        }
        if (admission.kind !== 'write') {
          settledIds.add(String(page._id));
          continue;
        }

        detectedCount += 1;

        for (const namespace of namespaces) {
          // Emit bulk-upsert instruction — NO remove instructions (v1 scope)
          await vaultInstruction.create({
            op: 'bulk-upsert',
            payload: {
              namespace,
              entries: [
                {
                  pageId: String(page._id),
                  pagePath: admission.pagePath,
                  revisionId: revision.toString(),
                },
              ],
            },
          });
          repairedCount += 1;
        }
        settledIds.add(String(page._id));
      }
    }

    // ------------------------------------------------------------------
    // Step 8: Update vault_sync_state (success path)
    // ------------------------------------------------------------------
    const existingDetected = stateDoc.driftDetectedSinceBoot ?? 0;
    const existingRepaired = stateDoc.driftRepairsEmittedSinceBoot ?? 0;

    await vaultSyncState.updateOne(
      { _id: 'singleton' },
      {
        $set: {
          driftLastWatermark:
            pages.length > 0 ? maxUpdatedAt : stateDoc.driftLastWatermark,
          driftLastSweepAt: new Date(),
          driftDetectedSinceBoot: existingDetected + detectedCount,
          driftRepairsEmittedSinceBoot: existingRepaired + repairedCount,
          driftLastError: null,
        },
      },
    );

    await releaseSettled(
      takenOver,
      new Set(sweepPages.map((page) => String(page._id))),
      settledIds,
    );

    // ------------------------------------------------------------------
    // Step 9: Emit audit events
    // ------------------------------------------------------------------
    if (detectedCount > 0) {
      await emitActivity(ACTION_DRIFT_DETECTED, { count: detectedCount });
    }
    if (repairedCount > 0) {
      await emitActivity(ACTION_DRIFT_REPAIRED, { count: repairedCount });
    }
  }

  return {
    start() {
      // Guard against double-start: clear existing interval first.
      if (intervalHandle != null) {
        clearInterval(intervalHandle);
      }
      intervalHandle = setInterval(() => {
        void tick();
      }, intervalMs);
    },

    stop() {
      if (intervalHandle != null) {
        clearInterval(intervalHandle);
        intervalHandle = null;
      }
    },

    _tick: tick,
  };
}
