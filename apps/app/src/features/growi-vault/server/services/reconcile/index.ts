/**
 * Public barrel for the vault reconcile module: the service factory and the
 * two collaborators the feature's startup wires into it.
 */

export { createHistoryStore } from './reconcile-history-store';
export type {
  ReconcileConfigManager,
  ReconcileLogEntry,
  ReconcileRejectReason,
  ReconcileRequest,
  ReconcileSubmitResult,
  ReconcileTargetType,
  VaultReconcileService,
  VaultReconcileServiceDeps,
} from './reconcile-service';
export { createVaultReconcileService } from './reconcile-service';
export { createReconcileTargetFinder } from './reconcile-target';
