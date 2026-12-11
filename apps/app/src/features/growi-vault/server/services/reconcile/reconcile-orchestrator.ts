/**
 * reconcile-orchestrator.ts
 *
 * Async worker that processes an accepted reconcile request:
 *   - Streams pages via cursor (with hard-cap limit)
 *   - Computes namespaces per page via VaultNamespaceMapper
 *   - Accumulates entries in per-namespace buffers
 *   - Flushes buffers as bulk-upsert instructions to vault_instructions
 *   - Records lifecycle status in vault_reconcile_log
 *   - Emits audit events via createActivity
 *
 * Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 5.4, 5.5, 6.10, 6.11
 * Design: Components and Interfaces > ReconcileOrchestrator
 */

import type { VaultInstructionModel } from '~/features/growi-vault/server/models/vault-instruction';
import type { VaultReconcileLogModel } from '~/features/growi-vault/server/models/vault-reconcile-log';
import loggerFactory from '~/utils/logger';

import { createAdmittedNamespaceBuffers } from '../admitted-namespace-buffers';
import type { RenameGate } from '../rename-gate';
import type {
  PageGrantState,
  VaultNamespaceMapper,
} from '../vault-namespace-mapper';
import type { ReconcileTargetType } from './reconcile-history-store';

const logger = loggerFactory(
  'growi:features:growi-vault:service:reconcile:orchestrator',
);

// ---------------------------------------------------------------------------
// Audit action constants
// ---------------------------------------------------------------------------

const ACTION_RECONCILE_STARTED = 'vault.reconcile.started';
const ACTION_RECONCILE_COMPLETED = 'vault.reconcile.completed';
const ACTION_RECONCILE_FAILED = 'vault.reconcile.failed';
const ACTION_RECONCILE_PARTIAL_ACL_FILTERED =
  'vault.reconcile.partial-acl-filtered';

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

interface ActivityData {
  action: string;
  user: null;
  ip: string;
  data?: Record<string, unknown>;
}

type CreateActivity = (activityData: ActivityData) => Promise<unknown>;

// Minimal page shape required by this module (lean() result)
interface StreamedPage extends PageGrantState {
  _id: { toString(): string };
  path?: string | null;
  revision?: { toString(): string } | null;
}

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** MongoDB FilterQuery subset accepted as eligibleQuery. */
export type PageQueryFilter = Record<string, unknown>;

export interface ReconcileOrchestrator {
  run(opts: {
    reconcileId: string;
    eligibleQuery: PageQueryFilter;
    /** Number of pages expected to be processed. Used as the hard-cap base. */
    plannedPageCount: number;
    triggeredBy: { userId: string; isAdmin: boolean };
    targetType: ReconcileTargetType;
    targetPath: string;
  }): Promise<void>;
}

// ---------------------------------------------------------------------------
// Factory dependencies
// ---------------------------------------------------------------------------

export interface ReconcileOrchestratorDeps {
  /** Page Mongoose model — used for cursor streaming. */
  pageModel: {
    find(query: PageQueryFilter): {
      limit(n: number): {
        lean(): {
          cursor(): AsyncIterable<StreamedPage> & { close(): Promise<void> };
        };
      };
    };
  };
  /** VaultInstruction model — write only, bulk-upsert op. */
  vaultInstruction: Pick<VaultInstructionModel, 'create'>;
  /** Namespace mapper — computes ACL-based namespaces for a page. */
  vaultNamespaceMapper: Pick<VaultNamespaceMapper, 'computePageNamespaces'>;
  /** VaultReconcileLog model — lifecycle record persistence. */
  vaultReconcileLog: Pick<VaultReconcileLogModel, 'updateOne'>;
  /** Decides whether each streamed page may be written now, and at which path. */
  renameGate: Pick<RenameGate, 'admitMany'>;
  /** Optional audit log factory. */
  createActivity?: CreateActivity;
  /** Max entries per bulk-upsert instruction per namespace. */
  chunkSize: number;
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function createReconcileOrchestrator(
  deps: ReconcileOrchestratorDeps,
): ReconcileOrchestrator {
  const {
    pageModel,
    vaultInstruction,
    vaultNamespaceMapper,
    vaultReconcileLog,
    renameGate,
    createActivity,
    chunkSize,
  } = deps;

  // -------------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------------

  /** Emit an audit activity; no-op when createActivity is not provided. */
  async function emitAudit(
    action: string,
    data?: Record<string, unknown>,
  ): Promise<void> {
    if (createActivity == null) return;
    await createActivity({ action, user: null, ip: '0.0.0.0', data });
  }

  // -------------------------------------------------------------------------
  // run()
  // -------------------------------------------------------------------------

  async function run(opts: {
    reconcileId: string;
    eligibleQuery: PageQueryFilter;
    plannedPageCount: number;
    triggeredBy: { userId: string; isAdmin: boolean };
    targetType: ReconcileTargetType;
    targetPath: string;
  }): Promise<void> {
    const {
      reconcileId,
      eligibleQuery,
      plannedPageCount,
      triggeredBy,
      targetType,
      targetPath,
    } = opts;

    const startedAt = new Date();

    // Step 1: Mark as running
    await vaultReconcileLog.updateOne(
      { reconcileId },
      { $set: { status: 'running', startedAt } },
    );

    // Step 2: Emit started audit
    await emitAudit(ACTION_RECONCILE_STARTED, {
      reconcileId,
      userId: triggeredBy.userId,
      isAdmin: triggeredBy.isAdmin,
      targetType,
      targetPath,
      plannedPageCount,
    });

    // Step 3: Build cursor with hard-cap
    const cursor = pageModel
      .find(eligibleQuery)
      .limit(plannedPageCount + 1)
      .lean()
      .cursor();

    let processedCount = 0;
    // The gate decides each namespace's pages right before they are inserted
    // (see growi-vault-reconcile design.md, ReconcileOrchestrator).
    const namespaceBuffers = createAdmittedNamespaceBuffers({
      renameGate,
      namespaceMapper: vaultNamespaceMapper,
      chunkSize,
      insert: async (namespace, entries) => {
        await vaultInstruction.create({
          op: 'bulk-upsert',
          payload: { namespace, entries: [...entries] },
          issuedAt: new Date(),
        });
      },
    });

    try {
      // Step 4–6: Stream pages
      for await (const page of cursor) {
        processedCount += 1;

        // Step 6: Hard-cap check — (plannedPageCount + 1)th page signals limit-exceeded
        if (processedCount > plannedPageCount) {
          await cursor.close();
          const completedAt = new Date();
          await vaultReconcileLog.updateOne(
            { reconcileId },
            {
              $set: {
                status: 'failed',
                lastError: 'limit-exceeded',
                completedAt,
              },
            },
          );
          await emitAudit(ACTION_RECONCILE_FAILED, {
            reconcileId,
            processedCount: plannedPageCount, // report capped count
            error: 'limit-exceeded',
          });
          return;
        }

        // Skip pages without a revision (e.g. auto-generated intermediate
        // path pages) — VaultInstruction.payload.entries[].revisionId is a
        // required field, so there is nothing valid to send, and there is no
        // content to sync anyway. Mirrors the same guard in bootstrap-runner.ts.
        if (page.revision == null) {
          continue;
        }

        await namespaceBuffers.add(
          {
            pageId: page._id.toString(),
            pagePath: page.path ?? '',
            revisionId: page.revision.toString(),
          },
          page,
        );
      }

      // Step 7: Flush remaining buffers after stream ends
      await namespaceBuffers.flushAll();

      const completedAt = new Date();
      const durationMs = completedAt.getTime() - startedAt.getTime();

      // Step 8: Partial ACL-filtered audit (non-admin only)
      if (!triggeredBy.isAdmin && processedCount < plannedPageCount) {
        await emitAudit(ACTION_RECONCILE_PARTIAL_ACL_FILTERED, {
          reconcileId,
          plannedPageCount,
          processedCount,
        });
      }

      // Step 9: Mark as completed
      await vaultReconcileLog.updateOne(
        { reconcileId },
        { $set: { status: 'completed', completedAt, processedCount } },
      );
      await emitAudit(ACTION_RECONCILE_COMPLETED, {
        reconcileId,
        processedCount,
        durationMs,
      });
    } catch (error) {
      // Step 10: Handle unexpected exceptions
      const completedAt = new Date();
      const errorMessage =
        error instanceof Error ? error.message : String(error);

      logger.warn(
        { reconcileId, error: errorMessage },
        'ReconcileOrchestrator: run failed',
      );

      await vaultReconcileLog.updateOne(
        { reconcileId },
        { $set: { status: 'failed', lastError: errorMessage, completedAt } },
      );
      await emitAudit(ACTION_RECONCILE_FAILED, {
        reconcileId,
        processedCount,
        error: errorMessage,
      });
    }
  }

  return { run };
}
