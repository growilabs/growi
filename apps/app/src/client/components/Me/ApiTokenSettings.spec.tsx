import { render, screen } from '@testing-library/react';

import { ApiTokenSettings } from './ApiTokenSettings';

type ApiTokenStore = {
  data?: string;
  isLoading: boolean;
  error?: Error;
};

const apiTokenStore = vi.hoisted((): { current: ApiTokenStore } => ({
  current: { isLoading: false },
}));
const toastErrorMock = vi.hoisted(() => vi.fn());

vi.mock('~/stores/personal-settings', () => ({
  useSWRxApiToken: () => ({ ...apiTokenStore.current, mutate: vi.fn() }),
}));
vi.mock('~/client/util/toastr', () => ({
  toastError: toastErrorMock,
  toastSuccess: vi.fn(),
  toastErrorOption: {},
}));
vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const NOT_ISSUED = 'page_me_apitoken.notice.apitoken_issued';
const queryTokenInput = () => screen.queryByTestId('grw-api-settings-input');
const getUpdateButton = () =>
  screen.getByTestId('grw-api-settings-update-button');

describe('ApiTokenSettings', () => {
  beforeEach(() => {
    toastErrorMock.mockClear();
  });

  it('shows the token once it is loaded', () => {
    apiTokenStore.current = { data: 'the-token', isLoading: false };

    render(<ApiTokenSettings />);

    expect(queryTokenInput()).toHaveValue('the-token');
    expect(screen.queryByText(NOT_ISSUED)).not.toBeInTheDocument();
    expect(getUpdateButton()).toBeEnabled();
  });

  it('says the token is not issued only after a response without one', () => {
    apiTokenStore.current = { isLoading: false };

    render(<ApiTokenSettings />);

    expect(screen.getByText(NOT_ISSUED)).toBeInTheDocument();
    expect(queryTokenInput()).not.toBeInTheDocument();
    expect(getUpdateButton()).toBeEnabled();
  });

  it('does not claim "not issued" and blocks regeneration while loading', () => {
    apiTokenStore.current = { isLoading: true };

    render(<ApiTokenSettings />);

    expect(screen.queryByText(NOT_ISSUED)).not.toBeInTheDocument();
    expect(getUpdateButton()).toBeDisabled();
  });

  it('reports a failed load instead of claiming "not issued"', () => {
    const error = new Error('failed to load');
    apiTokenStore.current = { isLoading: false, error };

    render(<ApiTokenSettings />);

    expect(screen.queryByText(NOT_ISSUED)).not.toBeInTheDocument();
    expect(toastErrorMock).toHaveBeenCalledWith(error, expect.anything());
    expect(getUpdateButton()).toBeEnabled();
  });
});
