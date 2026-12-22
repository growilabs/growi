import { redactAccessTokenFromEndpoint } from '~/server/util/redact-access-token-from-endpoint';

import type { OverwriteParams } from '../import-settings';

export const overwriteParams: OverwriteParams = {
  endpoint: (value) =>
    typeof value === 'string' ? redactAccessTokenFromEndpoint(value) : value,
};
