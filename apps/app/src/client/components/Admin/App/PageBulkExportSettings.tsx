import { type JSX, useCallback, useEffect, useState } from 'react';
import { LoadingSpinner } from '@growi/ui/dist/components';
import { useTranslation } from 'next-i18next';

import { apiv3Put } from '~/client/util/apiv3-client';
import { toastError, toastSuccess } from '~/client/util/toastr';
import { useSWRxAppSettings } from '~/stores/admin/app-settings';

import AdminUpdateButtonRow from '../Common/AdminUpdateButtonRow';
import { ConfirmModal } from './ConfirmModal';

const toAllowedHostsText = (hosts: string[] | undefined): string =>
  (hosts ?? []).join('\n');

const PageBulkExportSettings = (): JSX.Element => {
  const { t } = useTranslation(['admin', 'commons']);

  const { data, error, mutate } = useSWRxAppSettings();

  const [isBulkExportPagesEnabled, setIsBulkExportPagesEnabled] = useState(
    data?.isBulkExportPagesEnabled,
  );
  const [
    bulkExportDownloadExpirationSeconds,
    setBulkExportDownloadExpirationSeconds,
  ] = useState(data?.bulkExportDownloadExpirationSeconds);

  const [allowedHostsText, setAllowedHostsText] = useState(
    toAllowedHostsText(data?.bulkExportExternalImageAllowedHosts),
  );
  const isAllowedHostsFixedByEnvVar =
    data?.useOnlyEnvVarsForBulkExportExternalImageAllowedHosts === true;

  const [isReloadModalOpen, setReloadModalOpen] = useState(false);

  const changeBulkExportDownloadExpirationSeconds = (
    bulkExportDownloadExpirationDays: number,
  ) => {
    const bulkExportDownloadExpirationSeconds =
      bulkExportDownloadExpirationDays * 24 * 60 * 60;
    setBulkExportDownloadExpirationSeconds(bulkExportDownloadExpirationSeconds);
  };

  const onSubmitHandler = useCallback(async () => {
    // Only the enable flag affects the page-side export menu visibility, which
    // is hydrated once per page load and therefore needs a reload to reflect.
    // The expiration period is read server-side, so a reload prompt is unneeded.
    const isEnabledFlagChanged =
      isBulkExportPagesEnabled !== data?.isBulkExportPagesEnabled;
    try {
      // The server answers 409 when the list is sent while it is fixed by env var
      const externalImageAllowedHosts = isAllowedHostsFixedByEnvVar
        ? undefined
        : allowedHostsText
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line !== '');
      await apiv3Put('/app-settings/page-bulk-export-settings', {
        isBulkExportPagesEnabled,
        bulkExportDownloadExpirationSeconds,
        ...(externalImageAllowedHosts != null && { externalImageAllowedHosts }),
      });
      toastSuccess(
        t('commons:toaster.update_successed', {
          target: t('app_setting.page_bulk_export_settings'),
        }),
      );
      if (isEnabledFlagChanged) {
        setReloadModalOpen(true);
      }
    } catch (err) {
      toastError(err);
    }
    mutate();
  }, [
    isBulkExportPagesEnabled,
    bulkExportDownloadExpirationSeconds,
    allowedHostsText,
    isAllowedHostsFixedByEnvVar,
    data,
    mutate,
    t,
  ]);

  useEffect(() => {
    if (data?.useOnlyEnvVarForFileUploadType) {
      setIsBulkExportPagesEnabled(data?.envIsBulkExportPagesEnabled);
    } else {
      setIsBulkExportPagesEnabled(data?.isBulkExportPagesEnabled);
    }
    setBulkExportDownloadExpirationSeconds(
      data?.bulkExportDownloadExpirationSeconds,
    );
    setAllowedHostsText(
      toAllowedHostsText(data?.bulkExportExternalImageAllowedHosts),
    );
  }, [data]);

  const isLoading = data === undefined && error === undefined;

  return (
    <>
      {isLoading && (
        <div className="text-muted text-center mb-5">
          <LoadingSpinner className="me-1 fs-3" />
        </div>
      )}

      {!isLoading && (
        <>
          <p className="card custom-card bg-warning-subtle my-3">
            {t('admin:app_setting.page_bulk_export_explanation')} <br />
            <span className="text-danger mt-1">
              {t('admin:app_setting.page_bulk_export_warning')}
            </span>
          </p>

          <div className="my-4 row">
            <div className="text-start text-md-end col-md-3 col-form-label"></div>

            <div className="col-md-6">
              <div className="form-check form-switch form-check-info">
                <input
                  type="checkbox"
                  className="form-check-input"
                  id="cbIsPageBulkExportEnabled"
                  checked={isBulkExportPagesEnabled}
                  disabled={data?.useOnlyEnvVarsForIsBulkExportPagesEnabled}
                  onChange={(e) =>
                    setIsBulkExportPagesEnabled(e.target.checked)
                  }
                />
                <label
                  className="form-label form-check-label"
                  htmlFor="cbIsPageBulkExportEnabled"
                >
                  {t('app_setting.enable_page_bulk_export')}
                </label>
              </div>
              {data?.useOnlyEnvVarsForIsBulkExportPagesEnabled && (
                <p className="form-text text-muted">
                  <b
                    // biome-ignore lint/security/noDangerouslySetInnerHtml: includes markup from i18n strings
                    dangerouslySetInnerHTML={{
                      __html: t('admin:app_setting.fixed_by_env_var', {
                        envKey: 'BULK_EXPORT_PAGES_ENABLED',
                        envVar: isBulkExportPagesEnabled,
                      }),
                    }}
                  />
                </p>
              )}
            </div>
          </div>

          <div className="mb-4">
            <div className="row">
              <label
                className="text-start text-md-end col-md-3 col-form-label"
                htmlFor="admin-page-bulk-export-expiration"
              >
                {t('app_setting.page_bulk_export_storage_period')}
              </label>

              <div className="col-md-2">
                <select
                  className="form-select"
                  id="admin-page-bulk-export-expiration"
                  value={
                    (bulkExportDownloadExpirationSeconds ?? 0) / (24 * 60 * 60)
                  }
                  onChange={(e) => {
                    changeBulkExportDownloadExpirationSeconds(
                      Number(e.target.value),
                    );
                  }}
                >
                  {Array.from({ length: 7 }, (_, i) => i + 1).map((number) => (
                    <option
                      key={`be-download-expiration-option-${number}`}
                      value={number}
                    >
                      {number} {t('admin:days')}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className="mb-4">
            <div className="row">
              <label
                className="text-start text-md-end col-md-3 col-form-label"
                htmlFor="admin-page-bulk-export-external-image-allowed-hosts"
              >
                {t('app_setting.bulk_export_external_image_allowed_hosts')}
              </label>

              <div className="col-md-6">
                <textarea
                  className="form-control font-monospace"
                  id="admin-page-bulk-export-external-image-allowed-hosts"
                  rows={5}
                  placeholder={'images.example.com\n*.cdn.example.net'}
                  value={allowedHostsText}
                  disabled={isAllowedHostsFixedByEnvVar}
                  onChange={(e) => setAllowedHostsText(e.target.value)}
                />
                {isAllowedHostsFixedByEnvVar && (
                  <p className="form-text text-muted mb-1">
                    <b
                      // biome-ignore lint/security/noDangerouslySetInnerHtml: includes markup from i18n strings
                      dangerouslySetInnerHTML={{
                        __html: t('admin:app_setting.fixed_by_env_var', {
                          envKey: 'BULK_EXPORT_EXTERNAL_IMAGE_ALLOWED_HOSTS',
                          envVar: JSON.stringify(
                            data?.bulkExportExternalImageAllowedHosts ?? [],
                          ),
                          // The value is free-form text from an env var
                          interpolation: { escapeValue: true },
                        }),
                      }}
                    />
                  </p>
                )}
                <p className="form-text text-muted mb-1">
                  {t(
                    'app_setting.bulk_export_external_image_allowed_hosts_description',
                  )}
                </p>
                <p className="form-text text-muted">
                  {t(
                    'app_setting.bulk_export_external_image_allowed_hosts_notice',
                  )}
                </p>
              </div>
            </div>
          </div>

          <AdminUpdateButtonRow onClick={onSubmitHandler} />
        </>
      )}

      <ConfirmModal
        isModalOpen={isReloadModalOpen}
        title={t('admin:app_setting.page_bulk_export_reload_title')}
        headerClassName="text-primary"
        iconName="refresh"
        warningMessage={t('admin:app_setting.page_bulk_export_reload_prompt')}
        supplymentaryMessage={null}
        confirmButtonTitle={t('admin:app_setting.reload_page')}
        cancelButtonTitle={t(
          'admin:app_setting.page_bulk_export_reload_dismiss',
        )}
        onConfirm={() => {
          window.location.reload();
          return Promise.resolve();
        }}
        onCancel={() => setReloadModalOpen(false)}
      />
    </>
  );
};

export default PageBulkExportSettings;
