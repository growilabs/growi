import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Provider } from 'unstated';

import adminLocale from '^/public/static/locales/en_US/admin.json';
import AdminAppContainer from '~/client/services/AdminAppContainer';

import SiteUrlSetting from './SiteUrlSetting';

const { apiv3Put, toastError, toastSuccess } = vi.hoisted(() => ({
  apiv3Put: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

const restartWarning = adminLocale.app_setting.site_url.saml_restart_warning;

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) =>
      key === 'site_url.saml_restart_warning' ? restartWarning : key,
  }),
}));

vi.mock('~/client/util/apiv3-client', () => ({ apiv3Put }));
vi.mock('~/client/util/toastr', () => ({ toastError, toastSuccess }));
vi.mock('~/utils/logger', () => ({
  default: () => ({ error: vi.fn() }),
}));

const originalSiteUrl = 'https://wiki.example.com';
const updatedSiteUrl = 'https://docs.example.com';

const renderSiteUrlSetting = async () => {
  const adminAppContainer = new AdminAppContainer();
  await adminAppContainer.setState({
    siteUrl: originalSiteUrl,
    siteUrlUseOnlyEnvVars: false,
  });

  render(
    <Provider inject={[adminAppContainer]}>
      <SiteUrlSetting />
    </Provider>,
  );
};

const saveSiteUrl = (siteUrl: string) => {
  fireEvent.change(screen.getByPlaceholderText('e.g. https://my.growi.org'), {
    target: { value: siteUrl },
  });
  fireEvent.click(screen.getByRole('button', { name: 'commons:Update' }));
};

describe('Site URL SAML restart warning', () => {
  it('shows a restart warning after changing the URL when the server requires a restart', async () => {
    apiv3Put.mockResolvedValue({
      data: {
        siteUrlSettingParams: { siteUrl: updatedSiteUrl, requiresSamlRestart: true },
      },
    });
    await renderSiteUrlSetting();

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    saveSiteUrl(updatedSiteUrl);

    expect(await screen.findByRole('alert')).toHaveTextContent(restartWarning);
  });

  it.each([
    ['with SAML disabled', updatedSiteUrl],
    ['without changing the URL', originalSiteUrl],
  ])('does not show a restart warning when saving %s', async (_, siteUrl) => {
    apiv3Put.mockResolvedValue({
      data: { siteUrlSettingParams: { siteUrl, requiresSamlRestart: false } },
    });
    await renderSiteUrlSetting();
    saveSiteUrl(siteUrl);

    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('does not show a restart warning if the update fails', async () => {
    apiv3Put.mockRejectedValue(new Error('Save failed'));
    await renderSiteUrlSetting();
    saveSiteUrl(updatedSiteUrl);

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
