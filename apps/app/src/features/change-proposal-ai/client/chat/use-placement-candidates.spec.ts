// @vitest-environment happy-dom

import type { ReactNode } from 'react';
import { createElement } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
// biome-ignore lint/style/noRestrictedImports: import only types
import type { AxiosResponse } from 'axios';
import { SWRConfig } from 'swr';
import { mock } from 'vitest-mock-extended';

import * as apiv3Client from '~/client/util/apiv3-client';
import type { PathSuggestion } from '~/features/ai-tools/suggest-path/interfaces/suggest-path-types';

import { usePlacementCandidates } from './use-placement-candidates';

vi.mock('~/client/util/apiv3-client');
const mockedPost = vi.spyOn(apiv3Client, 'apiv3Post');

// Assigned after creation: overrides passed to mock() would be proxied deeply.
const responseOf = <T>(data: T): AxiosResponse<T> =>
  Object.assign(mock<AxiosResponse<T>>(), { data });

const suggestions: PathSuggestion[] = [
  {
    type: 'search',
    path: '/team/notes/',
    label: 'Team notes',
    description: 'Similar pages',
    grant: 1,
  },
];

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(
    SWRConfig,
    { value: { dedupingInterval: 0, provider: () => new Map() } },
    children,
  );

describe('usePlacementCandidates', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedPost.mockResolvedValue(responseOf({ suggestions }));
  });

  it('asks suggest-path with the body of the created page', async () => {
    const { result } = renderHook(
      () =>
        usePlacementCandidates({
          draftId: 'd1',
          operationKey: 'k1',
          body: '# Notes',
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.data).toEqual(suggestions);
    });
    expect(mockedPost).toHaveBeenCalledWith('/ai-tools/suggest-path', {
      body: '# Notes',
    });
  });

  it('does not ask without a target', () => {
    renderHook(() => usePlacementCandidates(null), { wrapper });

    expect(mockedPost).not.toHaveBeenCalled();
  });
});
