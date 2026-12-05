import { useCallback } from 'react';
import type { SWRResponse } from 'swr';
import useSWRImmutable from 'swr/immutable';

import { apiv3Get, apiv3Put } from '~/client/util/apiv3-client';

import type {
  McpSettingsResponse,
  McpSettingsUpdateRequest,
} from '../../interfaces/mcp-settings';

const KEY = '/mcp-settings';

export interface UseMcpSettings
  extends SWRResponse<McpSettingsResponse, Error> {
  /** Throws on failure so the caller can toast and keep its draft; revalidates on success. */
  save: (body: McpSettingsUpdateRequest) => Promise<void>;
}

export const useMcpSettings = (): UseMcpSettings => {
  const swr = useSWRImmutable<McpSettingsResponse, Error>(KEY, (endpoint) =>
    apiv3Get<McpSettingsResponse>(endpoint).then((res) => res.data),
  );

  const { mutate } = swr;

  const save = useCallback(
    async (body: McpSettingsUpdateRequest): Promise<void> => {
      await apiv3Put<McpSettingsResponse>(KEY, body);
      await mutate();
    },
    [mutate],
  );

  return { ...swr, save };
};
