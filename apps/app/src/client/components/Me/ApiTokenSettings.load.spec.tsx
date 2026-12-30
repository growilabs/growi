import { act, render, screen, waitFor } from '@testing-library/react';
import { SWRConfig, useSWRConfig } from 'swr';

import axios from '~/utils/axios';

import { ApiTokenSettings } from './ApiTokenSettings';

const toastError = vi.hoisted(() => vi.fn());

vi.mock('react-toastify', () => ({
  toast: { error: toastError, success: vi.fn() },
}));
vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('~/states/context', () => ({ useIsGuestUser: () => false }));

const NOT_ISSUED = 'page_me_apitoken.notice.apitoken_issued';
const getUpdateButton = () =>
  screen.getByTestId('grw-api-settings-update-button');

let revalidate: () => void;
const CaptureMutate = () => {
  const { mutate } = useSWRConfig();
  revalidate = () => mutate('/personal-setting/api-token');
  return null;
};

const renderWithSWR = () =>
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <CaptureMutate />
      <ApiTokenSettings />
    </SWRConfig>,
  );

const axiosFailure = (response?: unknown) =>
  Object.assign(new Error('request failed'), { isAxiosError: true, response });

describe('ApiTokenSettings loading', () => {
  beforeEach(() => {
    toastError.mockClear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // neither response carries an error list
  it.each([
    ['a 403 without an error list', { status: 403, data: 'Forbidden' }],
    ['a network failure', undefined],
  ])('shows an error on %s', async (_, response) => {
    vi.spyOn(axios, 'get').mockRejectedValue(axiosFailure(response));

    renderWithSWR();

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        'toaster.fetch_failed',
        expect.objectContaining({ toastId: 'api-token-load' }),
      ),
    );
    expect(screen.queryByText(NOT_ISSUED)).not.toBeInTheDocument();
  });

  it('keeps "not issued" and the button usable while revalidating', async () => {
    const get = vi
      .spyOn(axios, 'get')
      .mockResolvedValueOnce({ data: {} })
      .mockReturnValueOnce(new Promise(() => {}));
    renderWithSWR();
    await screen.findByText(NOT_ISSUED);

    // a block body keeps act() synchronous: mutate() returns a never-settling promise
    act(() => {
      revalidate();
    });

    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(screen.getByText(NOT_ISSUED)).toBeInTheDocument();
    expect(getUpdateButton()).toBeEnabled();
  });
});
