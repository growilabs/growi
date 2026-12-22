import type { JSX } from 'react';
import { useTranslation } from 'next-i18next';

type RelayModeFixedNoticeProps = {
  readonly show: boolean;
  readonly isCloud: boolean;
};

export const RelayModeFixedNotice = ({
  show,
  isCloud,
}: RelayModeFixedNoticeProps): JSX.Element | null => {
  const { t } = useTranslation();

  if (!show) {
    return null;
  }

  if (isCloud) {
    return (
      <p className="alert alert-info">
        {t(
          'admin:app_setting.file_delivery_method_note_for_the_only_env_option_cloud',
        )}
      </p>
    );
  }

  return (
    <p
      className="alert alert-info"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: fixed translation with a constant environment variable name
      dangerouslySetInnerHTML={{
        __html: t('admin:app_setting.fixed_by_env_var', {
          envKey: 'FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE',
          envVar: 'true',
        }),
      }}
    />
  );
};
