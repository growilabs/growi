import type { LegacyVaultInstructionOp } from '@growi/core/dist/interfaces/vault';

import type { RetrySchedule } from './retry-with-backoff.js';

export type FailurePolicy =
  | { readonly kind: 'give-up-after-retries' }
  | { readonly kind: 'retry-until-success' };

// Typed as Record so that adding an op to the shared contract fails compilation until a policy is chosen.
export const FAILURE_POLICY_BY_OP: Readonly<
  Record<LegacyVaultInstructionOp, FailurePolicy>
> = {
  upsert: { kind: 'give-up-after-retries' },
  'bulk-upsert': { kind: 'give-up-after-retries' },
  remove: { kind: 'give-up-after-retries' },
  'rename-prefix': { kind: 'give-up-after-retries' },
  'reset-all': { kind: 'retry-until-success' },
};

/** Takes the raw string read from the database, which may be an old or unknown op. */
export function failurePolicyFor(
  op: string,
):
  | { readonly op: LegacyVaultInstructionOp; readonly policy: FailurePolicy }
  | undefined {
  // hasOwn: a bare lookup would match prototype keys such as 'constructor'.
  if (!Object.hasOwn(FAILURE_POLICY_BY_OP, op)) {
    return undefined;
  }
  const knownOp = op as LegacyVaultInstructionOp;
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
      return UNBOUNDED_RETRY_SCHEDULE;
  }
}

const REPORT_EVERY_N_ATTEMPTS = 20;

/** True for attempt 1 and every 20th attempt after it (21, 41, ...). */
export function shouldReportRetry(attempt: number): boolean {
  return attempt >= 1 && (attempt - 1) % REPORT_EVERY_N_ATTEMPTS === 0;
}
