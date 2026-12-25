import type { JSX, ReactNode } from 'react';
import { createRef } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { mock } from 'vitest-mock-extended';

import type { IClearable } from '~/client/interfaces/clearable';
import { apiv3Get } from '~/client/util/apiv3-client';
import type { AuditlogSuggestionsResponse } from '~/interfaces/activity';

import { AuditLogSearchTypeahead } from './AuditLogSearchTypeahead';

vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Get: vi.fn(),
  apiv3Post: vi.fn(),
}));

vi.mock('~/states/server-configurations', () => ({
  auditLogEnabledAtom: {},
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

const USERNAME_HEADER = 'admin:audit_log_management.search.header.username';
const ENDPOINT_HEADER = 'admin:audit_log_management.search.header.endpoint';
const FETCH_FAILED = 'admin:audit_log_management.search.fetch_failed';
const NO_MATCH = 'admin:audit_log_management.search.no_match';
const ACTIVE_BADGE = 'commons:username_suggestion.active_user';
const INACTIVE_BADGE = 'commons:username_suggestion.inactive_user';

// react-bootstrap-typeahead's built-in menu labels; none may ever reach the screen.
const LIBRARY_DEFAULT_LABELS = [
  'Type to search...',
  'Searching...',
  'No matches found.',
];

// Comfortably past the component's 400ms search debounce.
const DEBOUNCE_SETTLE_MS = 600;

type ApiResponse = Awaited<ReturnType<typeof apiv3Get>>;
type Reply = AuditlogSuggestionsResponse | Error | Promise<ApiResponse>;

const toResponse = (data: AuditlogSuggestionsResponse): ApiResponse =>
  mock<ApiResponse>({ data });

const queryOf = (params: unknown): string | undefined =>
  params != null && typeof params === 'object' && 'q' in params
    ? String(params.q)
    : undefined;

// Answers by the requested q only; any other q stays pending forever, so a
// result shown on screen proves which q was actually sent.
const respondByQuery = (replies: Record<string, Reply>): void => {
  vi.mocked(apiv3Get).mockImplementation((_path, params) => {
    const q = queryOf(params);
    const reply = q != null ? replies[q] : undefined;
    if (reply == null) {
      return new Promise<ApiResponse>(() => {});
    }
    if (reply instanceof Promise) {
      return reply;
    }
    if (reply instanceof Error) {
      return Promise.reject(reply);
    }
    return Promise.resolve(toResponse(reply));
  });
};

const requestedQueries = (): (string | undefined)[] =>
  vi.mocked(apiv3Get).mock.calls.map(([, params]) => queryOf(params));

// Fresh SWR cache per render: the suggestion hook is `useSWRImmutable`.
const wrapper = ({ children }: { children: ReactNode }): JSX.Element => (
  // No automatic retry either: a recovered result proves the user's own input refetched.
  <SWRConfig
    value={{
      provider: () => new Map(),
      dedupingInterval: 0,
      shouldRetryOnError: false,
    }}
  >
    {children}
  </SWRConfig>
);

const renderTypeahead = (onChange = vi.fn()) => ({
  onChange,
  ...render(<AuditLogSearchTypeahead onChange={onChange} />, { wrapper }),
});

const SCOPE_SELECTOR = 'admin:audit_log_management.search.scope_selector';
const SCOPE_USERNAME = 'admin:audit_log_management.search.scope.username';
const SCOPE_ENDPOINT = 'admin:audit_log_management.search.scope.endpoint';

const scopeButton = (container: HTMLElement): HTMLElement => {
  const button = container.querySelector<HTMLElement>(
    '[data-testid="auditlog-search-scope-button"]',
  );
  if (button == null) throw new Error('scope button not rendered');
  return button;
};

const chooseScope = async (
  container: HTMLElement,
  labelKey: string,
): Promise<void> => {
  const menu = container.querySelector<HTMLElement>(
    '[data-testid="auditlog-search-scope-menu"]',
  );
  if (menu == null) throw new Error('scope menu not rendered');
  await userEvent.click(within(menu).getByText(labelKey));
};

const fieldsOfRequests = (): unknown[] =>
  vi
    .mocked(apiv3Get)
    .mock.calls.map(([, params]) =>
      params != null && typeof params === 'object' && 'field' in params
        ? params.field
        : undefined,
    );

const waitForDebounce = () =>
  act(() => new Promise((resolve) => setTimeout(resolve, DEBOUNCE_SETTLE_MS)));

const expectNothingShown = (): void => {
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  expect(screen.queryByText(NO_MATCH)).not.toBeInTheDocument();
  for (const label of LIBRARY_DEFAULT_LABELS) {
    expect(screen.queryByText(label)).not.toBeInTheDocument();
  }
};

const tokenTexts = (container: HTMLElement): string[] =>
  Array.from(container.querySelectorAll('.rbt-token')).map(
    (token) => token.textContent ?? '',
  );

describe('AuditLogSearchTypeahead', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    respondByQuery({});
  });

  it('renders the admin-namespaced placeholder', () => {
    renderTypeahead();

    expect(screen.getByRole('combobox')).toHaveAttribute(
      'placeholder',
      'admin:audit_log_management.search.placeholder',
    );
  });

  describe('suggestion menu', () => {
    it('groups users and URLs under headers, users first, with status badges and a link icon', async () => {
      respondByQuery({
        ali: {
          username: {
            activeUsernames: ['alice'],
            inactiveUsernames: ['alina'],
          },
          endpoint: { endpoints: ['/ali/page'] },
        },
      });
      renderTypeahead();

      await userEvent.type(screen.getByRole('combobox'), 'ali');

      const menu = await screen.findByRole('listbox');
      const headers = within(menu)
        .getAllByRole('heading')
        .map((h) => h.textContent);
      expect(headers).toEqual([USERNAME_HEADER, ENDPOINT_HEADER]);

      const options = within(menu).getAllByRole('option');
      expect(options).toHaveLength(3);
      const [alice, alina, endpoint] = options;

      expect(within(alice).getByText('alice')).toBeInTheDocument();
      expect(within(alice).getByText(ACTIVE_BADGE)).toBeInTheDocument();
      expect(within(alice).queryByText('link')).not.toBeInTheDocument();

      expect(within(alina).getByText('alina')).toBeInTheDocument();
      expect(within(alina).getByText(INACTIVE_BADGE)).toBeInTheDocument();

      expect(within(endpoint).getByText('/ali/page')).toBeInTheDocument();
      expect(within(endpoint).getByText('link')).toBeInTheDocument();
      expect(
        within(endpoint).queryByText(ACTIVE_BADGE),
      ).not.toBeInTheDocument();
      expect(
        within(endpoint).queryByText(INACTIVE_BADGE),
      ).not.toBeInTheDocument();
    });

    it('shows a single, non-selectable failure message when fetching fails', async () => {
      respondByQuery({ ali: new Error('network') });
      renderTypeahead();

      await userEvent.type(screen.getByRole('combobox'), 'ali');

      const menu = await screen.findByRole('listbox');
      expect(within(menu).getAllByText(FETCH_FAILED)).toHaveLength(1);
      expect(within(menu).queryAllByRole('option')).toHaveLength(0);
      expect(screen.queryByText(NO_MATCH)).not.toBeInTheDocument();
    });

    it.each([
      ['the same text', 'ali'],
      ['text that searches for the same keyword', 'ali?x=1'],
    ])('replaces the failure message with suggestions when %s is entered after recovery', async (_name, retyped) => {
      respondByQuery({ ali: new Error('network') });
      renderTypeahead();
      const input = screen.getByRole('combobox');
      await userEvent.type(input, 'ali');
      await screen.findByText(FETCH_FAILED);

      respondByQuery({ ali: { endpoint: { endpoints: ['/ali/page'] } } });
      await userEvent.clear(input);
      await userEvent.type(input, retyped);

      expect(
        await screen.findByRole('option', { name: /\/ali\/page/ }),
      ).toBeInTheDocument();
      expect(screen.queryByText(FETCH_FAILED)).not.toBeInTheDocument();
    });

    it('still searches for the latest text when an earlier fetch fails while typing', async () => {
      let rejectFetch: (error: Error) => void = () => {};
      const pending = new Promise<ApiResponse>((_resolve, reject) => {
        rejectFetch = reject;
      });
      respondByQuery({
        ali: pending,
        alic: { endpoint: { endpoints: ['/alice/page'] } },
      });
      renderTypeahead();
      const input = screen.getByRole('combobox');
      await userEvent.type(input, 'ali');
      await waitFor(() => {
        expect(requestedQueries()).toContain('ali');
      });

      // The failure lands while the search for 'alic' is still debounced.
      await userEvent.type(input, 'c');
      await act(async () => {
        rejectFetch(new Error('network'));
        await pending.catch(() => {});
      });
      expect(requestedQueries()).not.toContain('alic');

      expect(
        await screen.findByRole('option', { name: /\/alice\/page/ }),
      ).toBeInTheDocument();
    });

    it('shows a single no-match message, not the library default, when the API returns nothing', async () => {
      respondByQuery({ ali: {} });
      renderTypeahead();

      await userEvent.type(screen.getByRole('combobox'), 'ali');

      const menu = await screen.findByRole('listbox');
      expect(within(menu).getAllByText(NO_MATCH)).toHaveLength(1);
      expect(within(menu).queryAllByRole('option')).toHaveLength(0);
      for (const label of LIBRARY_DEFAULT_LABELS) {
        expect(screen.queryByText(label)).not.toBeInTheDocument();
      }
    });

    it('shows no no-match message when every returned suggestion is already selected', async () => {
      respondByQuery({
        ali: {
          username: { activeUsernames: ['alice'], inactiveUsernames: [] },
          endpoint: { endpoints: [] },
        },
      });
      const { container } = renderTypeahead();
      const input = screen.getByRole('combobox');

      await userEvent.type(input, 'ali');
      await userEvent.click(
        await screen.findByRole('option', { name: /alice/ }),
      );
      expect(tokenTexts(container)).toEqual([expect.stringContaining('alice')]);

      // Selecting empties the input, which alone would hide the no-match
      // message; it has to stay hidden once the same keyword is typed again.
      await userEvent.type(input, 'ali');
      await waitForDebounce();

      expect(input).toHaveValue('ali');
      expectNothingShown();
    });

    it('hides suggestions fetched for an older keyword once typing continues', async () => {
      respondByQuery({ abc: { endpoint: { endpoints: ['/abc/page'] } } });
      renderTypeahead();
      const input = screen.getByRole('combobox');

      await userEvent.type(input, 'abc');
      expect(
        await screen.findByRole('option', { name: /\/abc\/page/ }),
      ).toBeInTheDocument();

      // Asserted before the debounced search for 'abcd' fires, while the
      // 'abc' results are still the ones in hand.
      await userEvent.type(input, 'd');
      expect(requestedQueries()).not.toContain('abcd');
      expect(
        screen.queryByRole('option', { name: /\/abc\/page/ }),
      ).not.toBeInTheDocument();

      await waitFor(() => {
        expect(requestedQueries()).toContain('abcd');
      });
      expect(
        screen.queryByRole('option', { name: /\/abc\/page/ }),
      ).not.toBeInTheDocument();
    });
  });

  describe('keyboard selection', () => {
    const ENDPOINT = '/_api/v3/page';

    it('completes a fresh suggestion with Tab', async () => {
      respondByQuery({ '/_api/v3/p': { endpoint: { endpoints: [ENDPOINT] } } });
      const { container } = renderTypeahead();
      const input = screen.getByRole('combobox');

      await userEvent.type(input, '/_api/v3/p');
      await screen.findByRole('option', { name: /\/_api\/v3\/page/ });

      await userEvent.keyboard('{Tab}');

      expect(tokenTexts(container)).toEqual([
        expect.stringContaining(ENDPOINT),
      ]);
    });

    it.each([
      ['Tab', '{Tab}'],
      ['ArrowRight', '{ArrowRight}'],
      ['Enter', '{Enter}'],
    ])('does not select a stale suggestion with %s', async (_name, key) => {
      // The shortened keyword's request never resolves, so the shown
      // suggestion stays stale instead of turning fresh again.
      respondByQuery({
        '/_api/v3/pa': { endpoint: { endpoints: [ENDPOINT] } },
      });
      const { container } = renderTypeahead();
      const input = screen.getByRole('combobox');

      await userEvent.type(input, '/_api/v3/pa');
      await screen.findByRole('option', { name: /\/_api\/v3\/page/ });

      await userEvent.type(input, '{Backspace}');
      await userEvent.keyboard(key);

      expect(tokenTexts(container)).toEqual([]);
      expect(screen.queryByRole('option')).not.toBeInTheDocument();
    });
  });

  describe('when there is nothing to suggest yet', () => {
    it('shows nothing while the fetch for the typed keyword is pending, then one no-match', async () => {
      let resolveFetch: (response: ApiResponse) => void = () => {};
      const pending = new Promise<ApiResponse>((resolve) => {
        resolveFetch = resolve;
      });
      respondByQuery({ ali: pending });
      renderTypeahead();

      await userEvent.type(screen.getByRole('combobox'), 'ali');
      await waitFor(() => {
        expect(requestedQueries()).toContain('ali');
      });

      expectNothingShown();

      act(() => {
        resolveFetch(toResponse({}));
      });

      expect(await screen.findAllByText(NO_MATCH)).toHaveLength(1);
    });

    it('shows nothing when the empty input is focused', async () => {
      renderTypeahead();

      await userEvent.click(screen.getByRole('combobox'));
      await waitForDebounce();

      expect(screen.getByRole('combobox')).toHaveFocus();
      expectNothingShown();
    });

    it('shows nothing and fetches nothing for a single character', async () => {
      renderTypeahead();

      await userEvent.type(screen.getByRole('combobox'), 'a');
      await waitForDebounce();

      expectNothingShown();
      expect(apiv3Get).not.toHaveBeenCalled();
    });
  });

  describe('long input', () => {
    it('suggests for the first 100 characters of a 101-character input', async () => {
      const first100 = `/${'x'.repeat(99)}`;
      const suggested = `${first100}/target`;
      respondByQuery({ [first100]: { endpoint: { endpoints: [suggested] } } });
      renderTypeahead();
      const input = screen.getByRole('combobox');

      await userEvent.click(input);
      await userEvent.paste(`${first100}y`);

      const option = await screen.findByRole('option');
      expect(within(option).getByText(suggested)).toBeInTheDocument();
    });

    it('suggests for the path part of an input that passes 100 characters only with its query string', async () => {
      const pathPart = '/_api/v3/page';
      const pasted = `${pathPart}?q=${'y'.repeat(100)}`;
      respondByQuery({ [pathPart]: { endpoint: { endpoints: [pathPart] } } });
      renderTypeahead();
      const input = screen.getByRole('combobox');

      await userEvent.click(input);
      await userEvent.paste(pasted);

      const option = await screen.findByRole('option');
      expect(within(option).getByText(pathPart)).toBeInTheDocument();
    });
  });

  describe('selection change notification', () => {
    const ENDPOINT = '/_api/v3/page';

    it('shows a token and notifies the parent when a URL suggestion is chosen', async () => {
      respondByQuery({ '/_api/v3/p': { endpoint: { endpoints: [ENDPOINT] } } });
      const { container, onChange } = renderTypeahead();

      await userEvent.type(screen.getByRole('combobox'), '/_api/v3/p');
      await userEvent.click(
        await screen.findByRole('option', { name: /\/_api\/v3\/page/ }),
      );

      expect(tokenTexts(container)).toEqual([
        expect.stringContaining(ENDPOINT),
      ]);
      expect(onChange).toHaveBeenLastCalledWith({
        usernames: [],
        endpoints: [ENDPOINT],
      });
    });

    it('splits a mixed selection into usernames and endpoints, and tells the kinds apart on the tokens', async () => {
      respondByQuery({
        ali: {
          username: { activeUsernames: ['alice'], inactiveUsernames: [] },
          endpoint: { endpoints: ['/ali/page'] },
        },
      });
      const { container, onChange } = renderTypeahead();
      const input = screen.getByRole('combobox');

      await userEvent.type(input, 'ali');
      await userEvent.click(
        await screen.findByRole('option', { name: /alice/ }),
      );
      await userEvent.type(input, 'ali');
      await userEvent.click(
        await screen.findByRole('option', { name: /\/ali\/page/ }),
      );

      expect(onChange).toHaveBeenLastCalledWith({
        usernames: ['alice'],
        endpoints: ['/ali/page'],
      });
      const [userToken, endpointToken] = Array.from(
        container.querySelectorAll<HTMLElement>('.rbt-token'),
      );
      expect(within(userToken).getByText('person')).toBeInTheDocument();
      expect(within(userToken).queryByText('link')).not.toBeInTheDocument();
      expect(within(endpointToken).getByText('link')).toBeInTheDocument();
      expect(
        within(endpointToken).queryByText('person'),
      ).not.toBeInTheDocument();
    });

    it('notifies the parent with the value removed when a token is removed', async () => {
      respondByQuery({ '/_api/v3/p': { endpoint: { endpoints: [ENDPOINT] } } });
      const { container, onChange } = renderTypeahead();

      await userEvent.type(screen.getByRole('combobox'), '/_api/v3/p');
      await userEvent.click(
        await screen.findByRole('option', { name: /\/_api\/v3\/page/ }),
      );
      const token = container.querySelector<HTMLElement>('.rbt-token');
      if (token == null) throw new Error('token not rendered');
      await userEvent.click(within(token).getByRole('button'));

      expect(tokenTexts(container)).toEqual([]);
      expect(onChange).toHaveBeenLastCalledWith({
        usernames: [],
        endpoints: [],
      });
    });

    it('does not notify the parent on Enter without choosing a suggestion', async () => {
      respondByQuery({ ali: { endpoint: { endpoints: ['/ali/page'] } } });
      const { container, onChange } = renderTypeahead();
      const input = screen.getByRole('combobox');

      await userEvent.type(input, 'ali');
      await screen.findByRole('option', { name: /\/ali\/page/ });
      await userEvent.type(input, '{Enter}');

      expect(tokenTexts(container)).toEqual([]);
      expect(onChange).not.toHaveBeenCalled();
    });

    it('keeps existing tokens and does not notify when a later fetch fails', async () => {
      respondByQuery({
        ali: { endpoint: { endpoints: ['/ali/page'] } },
        bob: new Error('network'),
      });
      const { container, onChange } = renderTypeahead();
      const input = screen.getByRole('combobox');

      await userEvent.type(input, 'ali');
      await userEvent.click(
        await screen.findByRole('option', { name: /\/ali\/page/ }),
      );
      onChange.mockClear();

      await userEvent.type(input, 'bob');
      await screen.findByText(FETCH_FAILED);

      expect(tokenTexts(container)).toEqual([
        expect.stringContaining('/ali/page'),
      ]);
      expect(onChange).not.toHaveBeenCalled();
    });
  });

  describe('search scope', () => {
    const ENDPOINT = '/ali/page';

    it('shows the "select filter" label initially and the chosen scope name after switching', async () => {
      const { container } = renderTypeahead();

      expect(scopeButton(container)).toHaveTextContent(SCOPE_SELECTOR);

      await chooseScope(container, SCOPE_USERNAME);
      expect(scopeButton(container)).toHaveTextContent(SCOPE_USERNAME);

      await chooseScope(container, SCOPE_ENDPOINT);
      expect(scopeButton(container)).toHaveTextContent(SCOPE_ENDPOINT);
    });

    it('keeps existing tokens and does not notify the parent when the scope is switched', async () => {
      respondByQuery({ ali: { endpoint: { endpoints: [ENDPOINT] } } });
      const { container, onChange } = renderTypeahead();
      await userEvent.type(screen.getByRole('combobox'), 'ali');
      await userEvent.click(
        await screen.findByRole('option', { name: /\/ali\/page/ }),
      );
      onChange.mockClear();

      await chooseScope(container, SCOPE_USERNAME);

      expect(tokenTexts(container)).toEqual([
        expect.stringContaining(ENDPOINT),
      ]);
      expect(onChange).not.toHaveBeenCalled();
    });

    it('requests only the endpoint field once the URL scope is chosen', async () => {
      const { container } = renderTypeahead();
      await chooseScope(container, SCOPE_ENDPOINT);

      await userEvent.type(screen.getByRole('combobox'), 'ali');
      await waitFor(() => expect(apiv3Get).toHaveBeenCalled());

      expect(fieldsOfRequests().at(-1)).toEqual(['endpoint']);
    });

    it('requests both fields while the scope is all', async () => {
      renderTypeahead();

      await userEvent.type(screen.getByRole('combobox'), 'ali');
      await waitFor(() => expect(apiv3Get).toHaveBeenCalled());

      expect(fieldsOfRequests().at(-1)).toEqual(['username', 'endpoint']);
    });
  });

  describe('clear() via ref', () => {
    it('removes the tokens and restores the "select filter" label without notifying the parent', async () => {
      respondByQuery({ ali: { endpoint: { endpoints: ['/ali/page'] } } });
      const ref = createRef<IClearable>();
      const onChange = vi.fn();
      const { container } = render(
        <AuditLogSearchTypeahead ref={ref} onChange={onChange} />,
        { wrapper },
      );
      await chooseScope(container, SCOPE_ENDPOINT);
      await userEvent.type(screen.getByRole('combobox'), 'ali');
      await userEvent.click(
        await screen.findByRole('option', { name: /\/ali\/page/ }),
      );
      onChange.mockClear();

      act(() => ref.current?.clear());

      expect(tokenTexts(container)).toEqual([]);
      expect(screen.getByRole('combobox')).toHaveValue('');
      expect(scopeButton(container)).toHaveTextContent(SCOPE_SELECTOR);
      expect(onChange).not.toHaveBeenCalled();
    });
  });
});
