import type { IActivityParameters } from '~/server/models/activity';

/** Audit-logger callback shape (subset of activityService.createActivity). */
export type VaultActivityRecorder = (
  params: Pick<IActivityParameters, 'ip' | 'endpoint' | 'action' | 'user'>,
) => Promise<unknown>;
