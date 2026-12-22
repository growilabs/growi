// @vitest-environment happy-dom

import type { ReactNode } from 'react';
import { createElement } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import * as apiv3Client from '~/client/util/apiv3-client';

import type { OperationView } from '../../../interfaces';
import { toDiffSource, useSWRxOperationDiff } from './use-swrx-operation-diff';

vi.mock('~/client/util/apiv3-client');
const mockedApiv3Post = vi.spyOn(apiv3Client, 'apiv3Post');
const mockedApiv3Get = vi.spyOn(apiv3Client, 'apiv3Get');

type ApiResponse = Awaited<ReturnType<typeof apiv3Client.apiv3Post>>;

const buildResponse = (data: unknown): ApiResponse => ({
  data,
  status: 200,
  statusText: 'OK',
  headers: {},
  config: mock<ApiResponse['config']>(),
});

const wrapper = ({ children }: { children?: ReactNode }) =>
  createElement(
    SWRConfig,
    { value: { provider: () => new Map(), dedupingInterval: 0 } },
    children,
  );

const buildOperation = (overrides: Partial<OperationView>): OperationView => ({
  key: 'op-1',
  type: 'edit',
  status: 'applied',
  page: { id: 'page-1', path: '/page-1' },
  baseRevisionId: 'rev-base',
  resultRevisionId: 'rev-result',
  ...overrides,
});

describe('toDiffSource', () => {
  it('pairs the base revision with the created revision for an edit', () => {
    expect(toDiffSource(buildOperation({ type: 'edit' }))).toEqual({
      type: 'revisions',
      pair: {
        pageId: 'page-1',
        fromRevisionId: 'rev-base',
        toRevisionId: 'rev-result',
      },
    });
  });

  it('pairs the empty baseline with the created revision for a create', () => {
    expect(
      toDiffSource(
        buildOperation({ type: 'create', baseRevisionId: undefined }),
      ),
    ).toEqual({
      type: 'revisions',
      pair: {
        pageId: 'page-1',
        fromRevisionId: null,
        toRevisionId: 'rev-result',
      },
    });
  });

  it.each<OperationView['type']>([
    'move',
    'delete-completely',
  ])('has no diff for %s', (type) => {
    expect(toDiffSource(buildOperation({ type }))).toEqual({
      type: 'no-diff',
    });
  });

  it.each<OperationView['status']>([
    'failed',
    'stale',
    'skipped',
  ])('has no diff for an edit that is %s', (status) => {
    expect(
      toDiffSource(buildOperation({ status, resultRevisionId: undefined })),
    ).toEqual({ type: 'no-diff' });
  });

  it.each<OperationView['type']>([
    'edit',
    'create',
  ])('is unavailable for %s without a page', (type) => {
    expect(toDiffSource(buildOperation({ type, page: undefined }))).toEqual({
      type: 'unavailable',
    });
  });

  it.each<OperationView['type']>([
    'edit',
    'create',
  ])('is unavailable for %s without a result revision', (type) => {
    expect(
      toDiffSource(buildOperation({ type, resultRevisionId: undefined })),
    ).toEqual({ type: 'unavailable' });
  });

  it('is unavailable for an edit without a base revision', () => {
    expect(
      toDiffSource(buildOperation({ type: 'edit', baseRevisionId: undefined })),
    ).toEqual({ type: 'unavailable' });
  });

  it('is unavailable for a reverted create whose page is gone', () => {
    expect(
      toDiffSource(
        buildOperation({
          type: 'create',
          status: 'reverted',
          page: undefined,
        }),
      ),
    ).toEqual({ type: 'unavailable' });
  });
});

describe('toDiffSource for a pending operation', () => {
  const pending = (overrides: Partial<OperationView>): OperationView =>
    buildOperation({
      status: 'pending',
      resultRevisionId: undefined,
      proposedBody: 'new body',
      ...overrides,
    });

  it('compares the base revision with the proposed body for an edit', () => {
    expect(toDiffSource(pending({ type: 'edit' }))).toEqual({
      type: 'proposed',
      label: '/page-1',
      base: { pageId: 'page-1', revisionId: 'rev-base' },
      proposedBody: 'new body',
    });
  });

  it('compares an empty body with the proposed body for a create', () => {
    expect(
      toDiffSource(
        pending({
          type: 'create',
          page: undefined,
          baseRevisionId: undefined,
          path: '/new',
        }),
      ),
    ).toEqual({
      type: 'proposed',
      label: '/new',
      base: null,
      proposedBody: 'new body',
    });
  });

  it('treats an empty proposed body as a value, not as missing', () => {
    expect(toDiffSource(pending({ type: 'edit', proposedBody: '' }))).toEqual({
      type: 'proposed',
      label: '/page-1',
      base: { pageId: 'page-1', revisionId: 'rev-base' },
      proposedBody: '',
    });
    expect(
      toDiffSource(
        pending({ type: 'create', page: undefined, proposedBody: '' }),
      ),
    ).toMatchObject({ type: 'proposed', base: null, proposedBody: '' });
  });

  it.each<OperationView['type']>([
    'move',
    'delete-completely',
  ])('has no diff for a pending %s', (type) => {
    expect(toDiffSource(pending({ type }))).toEqual({ type: 'no-diff' });
  });

  it.each<[string, Partial<OperationView>]>([
    ['proposed body', { type: 'edit', proposedBody: undefined }],
    ['base revision', { type: 'edit', baseRevisionId: undefined }],
    ['page', { type: 'edit', page: undefined }],
    ['proposed body of a create', { type: 'create', proposedBody: undefined }],
  ])('is unavailable for a pending operation without its %s', (_name, o) => {
    expect(toDiffSource(pending(o))).toEqual({ type: 'unavailable' });
  });
});

describe('useSWRxOperationDiff', () => {
  beforeEach(() => {
    mockedApiv3Post.mockReset();
    mockedApiv3Get.mockReset();
  });

  it('sends exactly one pair and returns the diff when opened', async () => {
    mockedApiv3Post.mockResolvedValue(
      buildResponse({
        results: [
          {
            pageId: 'page-1',
            toRevisionId: 'rev-result',
            status: 'ok',
            diff: '--- a\n+++ b\n',
          },
        ],
      }),
    );

    const { result } = renderHook(
      () => useSWRxOperationDiff(buildOperation({}), true),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data).toEqual({
      type: 'diff',
      unifiedDiff: '--- a\n+++ b\n',
    });
    expect(mockedApiv3Post).toHaveBeenCalledTimes(1);
    expect(mockedApiv3Post.mock.calls[0][0]).toBe('/revisions/diff');
    expect(mockedApiv3Post.mock.calls[0][1]).toEqual({
      pairs: [
        {
          pageId: 'page-1',
          fromRevisionId: 'rev-base',
          toRevisionId: 'rev-result',
        },
      ],
    });
  });

  it('sends a null baseline for a create', async () => {
    mockedApiv3Post.mockResolvedValue(
      buildResponse({
        results: [
          {
            pageId: 'page-1',
            toRevisionId: 'rev-result',
            status: 'ok',
            diff: '+x\n',
          },
        ],
      }),
    );

    const { result } = renderHook(
      () =>
        useSWRxOperationDiff(
          buildOperation({ type: 'create', baseRevisionId: undefined }),
          true,
        ),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(mockedApiv3Post.mock.calls[0][1]).toEqual({
      pairs: [
        { pageId: 'page-1', fromRevisionId: null, toRevisionId: 'rev-result' },
      ],
    });
  });

  it('does not request while the diff is closed', async () => {
    const { result } = renderHook(
      () => useSWRxOperationDiff(buildOperation({}), false),
      { wrapper },
    );

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.data).toBeUndefined();
    expect(mockedApiv3Post).not.toHaveBeenCalled();
  });

  it('does not request for an operation without a diff', async () => {
    const { result } = renderHook(
      () => useSWRxOperationDiff(buildOperation({ type: 'move' }), true),
      { wrapper },
    );

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.data).toBeUndefined();
    expect(mockedApiv3Post).not.toHaveBeenCalled();
  });

  it.each<OperationView['type']>([
    'edit',
    'create',
  ])('is unavailable without any request for a %s with no page', async (type) => {
    const { result } = renderHook(
      () =>
        useSWRxOperationDiff(buildOperation({ type, page: undefined }), true),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data).toEqual({ type: 'unavailable' });
    expect(mockedApiv3Post).not.toHaveBeenCalled();
  });

  it('is unavailable without any request when the result revision is missing', async () => {
    const { result } = renderHook(
      () =>
        useSWRxOperationDiff(
          buildOperation({ resultRevisionId: undefined }),
          true,
        ),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data).toEqual({ type: 'unavailable' });
    expect(mockedApiv3Post).not.toHaveBeenCalled();
  });

  it.each([
    'forbidden',
    'invalid',
  ])('is unavailable when the API answers %s', async (status) => {
    mockedApiv3Post.mockResolvedValue(
      buildResponse({
        results: [{ pageId: 'page-1', toRevisionId: 'rev-result', status }],
      }),
    );

    const { result } = renderHook(
      () => useSWRxOperationDiff(buildOperation({}), true),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data).toEqual({ type: 'unavailable' });
  });

  it('is unavailable when the request fails', async () => {
    mockedApiv3Post.mockRejectedValue(new Error('network down'));

    const { result } = renderHook(
      () => useSWRxOperationDiff(buildOperation({}), true),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data).toEqual({ type: 'unavailable' });
  });

  it('is unavailable when the response has no result', async () => {
    mockedApiv3Post.mockResolvedValue(buildResponse({ results: [] }));

    const { result } = renderHook(
      () => useSWRxOperationDiff(buildOperation({}), true),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data).toEqual({ type: 'unavailable' });
  });

  describe('for a pending operation', () => {
    const pendingEdit = buildOperation({
      status: 'pending',
      resultRevisionId: undefined,
      proposedBody: 'line1\nnew\n',
    });

    it('fetches the base body and builds the diff against the proposed body', async () => {
      mockedApiv3Get.mockResolvedValue(
        buildResponse({ revision: { body: 'line1\nold\n' } }),
      );

      const { result } = renderHook(
        () => useSWRxOperationDiff(pendingEdit, true),
        { wrapper },
      );

      await waitFor(() => expect(result.current.data).toBeDefined());
      expect(mockedApiv3Get).toHaveBeenCalledTimes(1);
      expect(mockedApiv3Get.mock.calls[0][0]).toBe('/revisions/rev-base');
      expect(mockedApiv3Get.mock.calls[0][1]).toEqual({ pageId: 'page-1' });
      expect(mockedApiv3Post).not.toHaveBeenCalled();
      const data = result.current.data;
      expect(data?.type).toBe('diff');
      if (data?.type === 'diff') {
        expect(data.unifiedDiff).toContain('-old');
        expect(data.unifiedDiff).toContain('+new');
      }
    });

    it('builds an all-added diff for a create without any request', async () => {
      const { result } = renderHook(
        () =>
          useSWRxOperationDiff(
            buildOperation({
              type: 'create',
              status: 'pending',
              page: undefined,
              path: '/new',
              baseRevisionId: undefined,
              resultRevisionId: undefined,
              proposedBody: 'hello\n',
            }),
            true,
          ),
        { wrapper },
      );

      await waitFor(() => expect(result.current.data).toBeDefined());
      const data = result.current.data;
      expect(data?.type).toBe('diff');
      if (data?.type === 'diff') {
        expect(data.unifiedDiff).toContain('+hello');
      }
      expect(mockedApiv3Get).not.toHaveBeenCalled();
      expect(mockedApiv3Post).not.toHaveBeenCalled();
    });

    it('is unavailable when the base body cannot be fetched', async () => {
      mockedApiv3Get.mockRejectedValue(new Error('forbidden'));

      const { result } = renderHook(
        () => useSWRxOperationDiff(pendingEdit, true),
        { wrapper },
      );

      await waitFor(() => expect(result.current.data).toBeDefined());
      expect(result.current.data).toEqual({ type: 'unavailable' });
    });

    it('does not fetch while closed', async () => {
      renderHook(() => useSWRxOperationDiff(pendingEdit, false), { wrapper });

      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(mockedApiv3Get).not.toHaveBeenCalled();
    });
  });
});
