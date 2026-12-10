import type {
  LegacyVaultInstructionOp,
  VaultInstructionOp,
} from '@growi/core/dist/interfaces/vault';

import type { RetrySchedule } from './retry-with-backoff.js';

/** Every op vault-manager accepts until the legacy ops are removed (task 6.3). */
export type KnownInstructionOp = LegacyVaultInstructionOp | VaultInstructionOp;

export type FailurePolicy =
  | { readonly kind: 'give-up-after-retries' }
  | { readonly kind: 'retry-until-success' }
  /** Never give up, but wait and retry at the tail of the queue, not at its head (research.md P5). */
  | { readonly kind: 'requeue-until-success' };

// Typed as Record so that adding an op to the shared contract fails compilation until a policy is chosen.
export const FAILURE_POLICY_BY_OP: Readonly<
  Record<KnownInstructionOp, FailurePolicy>
> = {
  upsert: { kind: 'give-up-after-retries' },
  'bulk-upsert': { kind: 'give-up-after-retries' },
  remove: { kind: 'give-up-after-retries' },
  'rename-prefix': { kind: 'give-up-after-retries' },
  'reset-all': { kind: 'retry-until-success' },
  'place-pages': { kind: 'requeue-until-success' },
  reconcile: { kind: 'requeue-until-success' },
  rebuild: { kind: 'requeue-until-success' },
};

/** Takes the raw string read from the database, which may be an old or unknown op. */
export function failurePolicyFor(
  op: string,
):
  | { readonly op: KnownInstructionOp; readonly policy: FailurePolicy }
  | undefined {
  // hasOwn: a bare lookup would match prototype keys such as 'constructor'.
  if (!Object.hasOwn(FAILURE_POLICY_BY_OP, op)) {
    return undefined;
  }
  const knownOp = op as KnownInstructionOp;
  return { op: knownOp, policy: FAILURE_POLICY_BY_OP[knownOp] };
}

const RETRY_DELAYS_MS: readonly number[] = [
  1_000, 2_000, 4_000, 8_000, 15_000, 30_000,
];

/** Total 60 seconds, at most 7 attempts. */
export const BOUNDED_RETRY_SCHEDULE: RetrySchedule = {
  delaysMs: RETRY_DELAYS_MS,
  repeatLast: false,
};

export const UNBOUNDED_RETRY_SCHEDULE: RetrySchedule = {
  delaysMs: RETRY_DELAYS_MS,
  repeatLast: true,
};

export function scheduleFor(policy: FailurePolicy): RetrySchedule {
  switch (policy.kind) {
    case 'give-up-after-retries':
      return BOUNDED_RETRY_SCHEDULE;
    case 'retry-until-success':
    case 'requeue-until-success':
      return UNBOUNDED_RETRY_SCHEDULE;
  }
}

/** The wait before requeueing an instruction that has failed `failures` (>= 1) times in a row. */
export function requeueDelayMs(failures: number): number {
  const { delaysMs } = UNBOUNDED_RETRY_SCHEDULE;
  return delaysMs[Math.min(Math.max(failures, 1), delaysMs.length) - 1];
}

const REPORT_EVERY_N_ATTEMPTS = 20;

/** True for attempt 1 and every 20th attempt after it (21, 41, ...). */
export function shouldReportRetry(attempt: number): boolean {
  return attempt >= 1 && (attempt - 1) % REPORT_EVERY_N_ATTEMPTS === 0;
}
