// @vitest-environment happy-dom

import type { ReactNode } from 'react';
import { createElement } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
// biome-ignore lint/style/noRestrictedImports: import only types
import type { AxiosResponse } from 'axios';
import { SWRConfig } from 'swr';
import { mock } from 'vitest-mock-extended';

import * as apiv3Client from '~/client/util/apiv3-client';

import type { AiRecordView } from '../../interfaces';
import { useAiRecord } from '.';

vi.mock('~/client/util/apiv3-client');
const mockedGet = vi.spyOn(apiv3Client, 'apiv3Get');

// Assigned after creation: overrides passed to mock() would be proxied deeply.
const responseOf = <T>(data: T): AxiosResponse<T> =>
  Object.assign(mock<AxiosResponse<T>>(), { data });

const record: AiRecordView = {
  proposalId: 'p1',
  summary: 'Fix typos',
  modelLabel: 'Model',
  thread: { id: 't1', isDeleted: false },
  readPages: [{ id: 'pg1', path: '/a' }],
  createdAt: '2026-12-01T00:00:00.000Z',
};

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(
    SWRConfig,
    { value: { dedupingInterval: 0, provider: () => new Map() } },
    children,
  );

describe('useAiRecord', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reads the AI record of the proposal', async () => {
    mockedGet.mockResolvedValue(responseOf({ record }));

    const { result } = renderHook(() => useAiRecord('p1'), { wrapper });

    await waitFor(() => {
      expect(result.current.data).toEqual({ type: 'found', record });
    });
    expect(mockedGet).toHaveBeenCalledWith('/change-proposal-ai/records/p1');
  });

  it('answers not-found when the API has no record to show', async () => {
    mockedGet.mockRejectedValue([{ code: 'notfound', message: 'Not found' }]);

    const { result } = renderHook(() => useAiRecord('p1'), { wrapper });

    await waitFor(() => {
      expect(result.current.data).toEqual({ type: 'not-found' });
    });
  });

  it('fails on other errors', async () => {
    mockedGet.mockRejectedValue([{ code: 'get-failed', message: 'Failed' }]);

    const { result } = renderHook(() => useAiRecord('p1'), { wrapper });

    await waitFor(() => {
      expect(result.current.error).toBeInstanceOf(Error);
    });
    expect(result.current.data).toBeUndefined();
  });

  it('does not fetch without a proposal id', () => {
    renderHook(() => useAiRecord(null), { wrapper });

    expect(mockedGet).not.toHaveBeenCalled();
  });
});
