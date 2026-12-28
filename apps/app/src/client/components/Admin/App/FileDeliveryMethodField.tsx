import type { JSX } from 'react';
import { useTranslation } from 'next-i18next';

type FileDeliveryMethodFieldProps = {
  readonly isRelayMode: boolean;
  readonly onChange: (isRelayMode: boolean) => void;
  readonly isFixedByEnvVar: boolean;
  readonly isCloud: boolean;
};

export const FileDeliveryMethodField = ({
  isRelayMode,
  onChange,
  isFixedByEnvVar,
  isCloud,
}: FileDeliveryMethodFieldProps): JSX.Element => {
  const { t } = useTranslation();

  return (
    <div className="row my-3">
      <span className="text-start text-md-end col-md-3 col-form-label">
        {t('admin:app_setting.file_delivery_method')}
      </span>

      <div className="col-md-6">
        <div className="dropdown">
          <button
            className="btn btn-outline-secondary dropdown-toggle"
            type="button"
            data-bs-toggle="dropdown"
            aria-haspopup="true"
            aria-expanded="true"
            disabled={isFixedByEnvVar}
          >
            {isRelayMode
              ? t('admin:app_setting.file_delivery_method_relay')
              : t('admin:app_setting.file_delivery_method_redirect')}
          </button>
          <div className="dropdown-menu">
            <button
              className="dropdown-item"
              type="button"
              disabled={isFixedByEnvVar}
              onClick={() => onChange(true)}
            >
              {t('admin:app_setting.file_delivery_method_relay')}
            </button>
            <button
              className="dropdown-item"
              type="button"
              disabled={isFixedByEnvVar}
              onClick={() => onChange(false)}
            >
              {t('admin:app_setting.file_delivery_method_redirect')}
            </button>
          </div>
        </div>

        {isFixedByEnvVar &&
          (isCloud ? (
            <p className="alert alert-info mt-2">
              {t(
                'admin:app_setting.file_delivery_method_note_for_the_only_env_option_cloud',
              )}
            </p>
          ) : (
            <p
              className="alert alert-info mt-2"
              // biome-ignore lint/security/noDangerouslySetInnerHtml: fixed translation with a constant environment variable name
              dangerouslySetInnerHTML={{
                __html: t('admin:app_setting.fixed_by_env_var', {
                  envKey: 'FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE',
                  envVar: 'true',
                }),
              }}
            />
          ))}

        <p className="form-text text-muted small">
          {t('admin:app_setting.file_delivery_method_redirect_info')}
          <br />
          {t('admin:app_setting.file_delivery_method_relay_info')}
        </p>
      </div>
    </div>
  );
};
