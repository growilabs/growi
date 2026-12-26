import { renderHook, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { mock } from 'vitest-mock-extended';

import { apiv3Get } from '~/client/util/apiv3-client';

import { useSWRxAuditlogSuggestions } from './activity';

vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Get: vi.fn(),
  apiv3Post: vi.fn(),
}));

vi.mock('~/states/server-configurations', () => ({
  auditLogEnabledAtom: {},
}));

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>
);

describe('useSWRxAuditlogSuggestions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiv3Get).mockResolvedValue(
      mock<Awaited<ReturnType<typeof apiv3Get>>>({ data: { suggestions: {} } }),
    );
  });

  it('sends all fields in one request when given an array', async () => {
    const { result } = renderHook(
      () => useSWRxAuditlogSuggestions(['username', 'endpoint'], 'abc', 5),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data).toBeDefined());

    expect(apiv3Get).toHaveBeenCalledTimes(1);
    expect(apiv3Get).toHaveBeenCalledWith('/activity/suggestions', {
      field: ['username', 'endpoint'],
      q: 'abc',
      limit: 5,
    });
  });

  it('keeps the single-field request unchanged', async () => {
    const { result } = renderHook(
      () => useSWRxAuditlogSuggestions('username', 'abc'),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data).toBeDefined());

    expect(apiv3Get).toHaveBeenCalledTimes(1);
    expect(apiv3Get).toHaveBeenCalledWith('/activity/suggestions', {
      field: 'username',
      q: 'abc',
      limit: 5,
    });
  });

  it('does not refetch when re-rendered with an equal array', async () => {
    const { result, rerender } = renderHook(
      () => useSWRxAuditlogSuggestions(['username', 'endpoint'], 'abc'),
      { wrapper },
    );
    await waitFor(() => expect(result.current.data).toBeDefined());

    rerender();
    rerender();

    expect(apiv3Get).toHaveBeenCalledTimes(1);
  });

  it('does not request when q is blank', () => {
    renderHook(
      () => useSWRxAuditlogSuggestions(['username', 'endpoint'], '  '),
      {
        wrapper,
      },
    );

    expect(apiv3Get).not.toHaveBeenCalled();
  });
});
