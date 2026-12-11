import type { VaultInstructionModel } from '~/features/growi-vault/server/models/vault-instruction';
import type { VaultSyncStateModel } from '~/features/growi-vault/server/models/vault-sync-state';
import loggerFactory from '~/utils/logger';

import type { Admission, RenameGate, TakenOverChanges } from '../rename-gate';
import type { VaultNamespaceMapper } from '../vault-namespace-mapper';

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

  /**
   * Stop the interval so no further ticks fire, and wait for a running tick
   * to finish.
   */
  stop(): Promise<void>;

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
  namespaceMapper: Pick<VaultNamespaceMapper, 'computePageNamespaces'>;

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
  // Set while a tick runs; see growi-vault-resilience design.md, DriftDetector.
  let runningTick: Promise<void> | null = null;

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

  /** Records a failed tick; the watermark stays put so the next tick retries. */
  async function failTick(
    logMessage: string,
    lastError: string,
    details: Record<string, unknown>,
  ): Promise<void> {
    logger.warn(details, logMessage);
    await vaultSyncState.updateOne(
      { _id: 'singleton' },
      { $set: { driftLastError: lastError } },
    );
    await emitActivity(ACTION_DRIFT_SWEEP_FAILED, details);
  }

  const errorMessageOf = (err: unknown): string =>
    err instanceof Error ? err.message : String(err);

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
      const error = errorMessageOf(err);
      await failTick(
        'Drift sweep take-over failed',
        `Taking over stopped renames failed: ${error}`,
        { error },
      );
      return;
    }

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
      const error = errorMessageOf(err);
      await failTick(
        'Drift sweep query failed',
        `Drift sweep query failed: ${error}`,
        { error },
      );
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

    for (let start = 0; start < sweepPages.length; start += ADMIT_SLICE_SIZE) {
      const slice = sweepPages.slice(start, start + ADMIT_SLICE_SIZE);

      let admissions: ReadonlyMap<string, Admission>;
      try {
        // biome-ignore lint/performance/noAwaitInLoops: each slice is decided right before its own writes
        admissions = await renameGate.admitMany(
          slice
            .filter((page) => page.revision != null)
            .map((page) => ({ id: String(page._id), path: page.path })),
        );
      } catch (err) {
        const error = errorMessageOf(err);
        await failTick(
          'Drift sweep rename gate failed',
          `Rename gate failed: ${error}`,
          { error },
        );
        return;
      }

      for (const page of slice) {
        const pageId = String(page._id);

        // Skip pages without a revision (e.g. auto-generated intermediate path
        // pages) — VaultInstruction.payload.entries[].revisionId is a required
        // field, so there is nothing valid to send, and there is no content to
        // sync anyway. Mirrors the same guard in bootstrap-runner.ts.
        const revision = page.revision;
        // A held page stays recorded on its rename, which writes it when it
        // finishes, so the watermark may still move past it.
        const admission = admissions.get(pageId);
        if (revision == null || admission?.kind !== 'write') {
          continue;
        }

        // The grant the gate read with the path, not the one swept above: a
        // grant change in between must not be written back (Req 4.29 of
        // growi-vault-gateway).
        let namespaces: ReadonlyArray<string>;
        try {
          namespaces = namespaceMapper.computePageNamespaces(
            admission.grantState,
          ).current;
        } catch (err) {
          const error = errorMessageOf(err);
          await failTick(
            'Drift sweep namespace mapper failed',
            `Namespace mapper failed for page ${pageId}: ${error}`,
            { pageId, error },
          );
          return;
        }

        // Only pages that are written count (see growi-vault-resilience
        // design.md, DriftDetector).
        if (namespaces.length > 0) {
          detectedCount += 1;
        }

        for (const namespace of namespaces) {
          try {
            // Emit bulk-upsert instruction — NO remove instructions (v1 scope)
            await vaultInstruction.create({
              op: 'bulk-upsert',
              payload: {
                namespace,
                entries: [
                  {
                    pageId,
                    pagePath: admission.pagePath,
                    revisionId: revision.toString(),
                  },
                ],
              },
            });
          } catch (err) {
            const error = errorMessageOf(err);
            await failTick(
              'Drift sweep write failed',
              `Writing the repair for page ${pageId} failed: ${error}`,
              { pageId, error },
            );
            return;
          }
          repairedCount += 1;
        }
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

    // Reaching here, every taken-over page was written or had nothing to
    // write (see growi-vault-resilience design.md, DriftDetector). A failed
    // release leaves them recorded for the next tick, which is harmless.
    if (takenOver.pageIds.length > 0) {
      try {
        await renameGate.releaseTakenOver(takenOver);
      } catch (err) {
        logger.warn(
          { error: errorMessageOf(err), count: takenOver.pageIds.length },
          'Drift sweep failed to release pages taken over from stopped renames',
        );
      }
    }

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
        if (runningTick != null) {
          logger.warn(
            'Drift sweep skipped: the previous tick is still running',
          );
          return;
        }
        runningTick = tick()
          .catch(async (err) => {
            const error = errorMessageOf(err);
            logger.warn({ error }, 'Drift sweep tick failed');
            await emitActivity(ACTION_DRIFT_SWEEP_FAILED, { error });
          })
          .finally(() => {
            runningTick = null;
          });
      }, intervalMs);
    },

    async stop() {
      if (intervalHandle != null) {
        clearInterval(intervalHandle);
        intervalHandle = null;
      }
      await runningTick;
    },

    _tick: tick,
  };
}
