import { type JSX, useEffect, useState } from 'react';
import { useTranslation } from 'next-i18next';

// Usually the first sync takes less than this, and the alert would only flicker
const SHOW_DELAY_MS = 300;

/** Tells why the editor does not accept input yet */
export const InitialSyncAlert = (): JSX.Element => {
  const { t } = useTranslation();
  const [isShown, setIsShown] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setIsShown(true), SHOW_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  if (!isShown) {
    return <></>;
  }
  return (
    <div className="alert alert-info rounded-0 m-0 small" role="status">
      {t('page_edit.waiting_for_first_sync')}
    </div>
  );
};
