import { renderHook, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { mock } from 'vitest-mock-extended';

import { apiv3Get } from '~/client/util/apiv3-client';
import type { AuditlogSuggestionsResponse } from '~/interfaces/activity';
import { AUDITLOG_SUGGESTION_QUERY_MAX_LENGTH } from '~/interfaces/activity';

import type { AuditLogSearchScope } from './search-scopes';
import {
  AUDITLOG_SEARCH_SUGGESTION_LIMIT,
  useAuditLogSearchSuggestions,
} from './use-auditlog-search-suggestions';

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

const respondWith = (data: AuditlogSuggestionsResponse): void => {
  vi.mocked(apiv3Get).mockResolvedValue(
    mock<Awaited<ReturnType<typeof apiv3Get>>>({ data }),
  );
};

const render = (keyword: string, scope: AuditLogSearchScope) =>
  renderHook(() => useAuditLogSearchSuggestions(keyword, scope), { wrapper });

describe('useAuditLogSearchSuggestions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    respondWith({});
  });

  describe('requests', () => {
    it('fetches both fields in a single request for the all scope', async () => {
      const { result } = render('abc', 'all');

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      expect(apiv3Get).toHaveBeenCalledTimes(1);
      expect(apiv3Get).toHaveBeenCalledWith('/activity/suggestions', {
        field: ['username', 'endpoint'],
        q: 'abc',
        limit: AUDITLOG_SEARCH_SUGGESTION_LIMIT,
      });
      expect(result.current.fields).toEqual(['username', 'endpoint']);
    });

    it('fetches only endpoint for the endpoint scope', async () => {
      const { result } = render('abc', 'endpoint');

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      expect(apiv3Get).toHaveBeenCalledTimes(1);
      expect(apiv3Get).toHaveBeenCalledWith(
        '/activity/suggestions',
        expect.objectContaining({ field: ['endpoint'] }),
      );
      expect(result.current.fields).toEqual(['endpoint']);
    });

    it('fetches only username for the username scope', async () => {
      const { result } = render('abc', 'username');

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      expect(apiv3Get).toHaveBeenCalledWith(
        '/activity/suggestions',
        expect.objectContaining({ field: ['username'] }),
      );
    });

    it.each<AuditLogSearchScope>([
      'all',
      'username',
      'endpoint',
    ])('sends no request for a too-short keyword (%s)', (scope) => {
      const { result } = render('a', scope);

      expect(result.current.options).toEqual([]);
      expect(result.current.isLoading).toBe(false);
      expect(result.current.error).toBe(false);
      expect(apiv3Get).not.toHaveBeenCalled();
    });

    it('sends no request when the part before ? is too short', () => {
      render('a?x=1234', 'all');

      expect(apiv3Get).not.toHaveBeenCalled();
    });

    it('queries with the part before ?', async () => {
      const { result } = render('/api/v3?foo=bar', 'endpoint');

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      expect(apiv3Get).toHaveBeenCalledWith(
        '/activity/suggestions',
        expect.objectContaining({ q: '/api/v3' }),
      );
    });

    it('truncates the query to the maximum length', async () => {
      const keyword = 'a'.repeat(AUDITLOG_SUGGESTION_QUERY_MAX_LENGTH + 1);
      const { result } = render(keyword, 'endpoint');

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      expect(apiv3Get).toHaveBeenCalledWith(
        '/activity/suggestions',
        expect.objectContaining({
          q: 'a'.repeat(AUDITLOG_SUGGESTION_QUERY_MAX_LENGTH),
        }),
      );
    });
  });

  describe('result', () => {
    it('maps usernames with status and endpoints, in field order', async () => {
      respondWith({
        username: { activeUsernames: ['alice'], inactiveUsernames: ['bob'] },
        endpoint: { endpoints: ['/page', '/user'] },
      });

      const { result } = render('abc', 'all');

      await waitFor(() => expect(result.current.options).toHaveLength(4));

      expect(result.current.options).toEqual([
        { kind: 'username', value: 'alice', status: 'active' },
        { kind: 'username', value: 'bob', status: 'inactive' },
        { kind: 'endpoint', value: '/page' },
        { kind: 'endpoint', value: '/user' },
      ]);
    });

    it('returns only the options of the requested scope', async () => {
      respondWith({ endpoint: { endpoints: ['/page'] } });

      const { result } = render('abc', 'endpoint');

      await waitFor(() => expect(result.current.options).toHaveLength(1));

      expect(result.current.options).toEqual([
        { kind: 'endpoint', value: '/page' },
      ]);
      expect(result.current.error).toBe(false);
    });

    it('reports an error and stops loading when the request fails', async () => {
      vi.mocked(apiv3Get).mockRejectedValue(new Error('boom'));

      const { result } = render('abc', 'all');

      await waitFor(() => expect(result.current.error).toBe(true));

      expect(result.current.isLoading).toBe(false);
      expect(result.current.options).toEqual([]);
    });
  });
});
