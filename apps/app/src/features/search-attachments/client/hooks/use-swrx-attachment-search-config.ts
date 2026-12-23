import { useCallback } from 'react';
import useSWR from 'swr';

import { apiv3Get, apiv3Put } from '~/client/util/apiv3-client';

import type {
  AttachmentSearchConfig,
  AttachmentSearchConfigUpdate,
} from '../../interfaces/attachment-search';

const CONFIG_PATH = '/admin/attachment-search/config';

const fetchConfig = async (path: string): Promise<AttachmentSearchConfig> => {
  const res = await apiv3Get<{ config: AttachmentSearchConfig }>(path);
  return res.data.config;
};

export const useSWRxAttachmentSearchConfig = (): {
  readonly data: AttachmentSearchConfig | undefined;
  readonly error: unknown;
  readonly update: (body: AttachmentSearchConfigUpdate) => Promise<void>;
} => {
  const { data, error, mutate } = useSWR(CONFIG_PATH, fetchConfig);

  // Rejects with the server's errors (e.g. `config_locked_by_env_vars`) so the caller can show them.
  // Re-fetches on failure too: a 409 means the fetched config is stale (now pinned by env vars).
  const update = useCallback(
    async (body: AttachmentSearchConfigUpdate): Promise<void> => {
      try {
        await apiv3Put(CONFIG_PATH, body);
      } finally {
        await mutate();
      }
    },
    [mutate],
  );

  return { data, error, update };
};
