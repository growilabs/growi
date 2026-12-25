import React, { useCallback, useEffect } from 'react';
import { useTranslation } from 'next-i18next';

import { apiv3Put } from '~/client/util/apiv3-client';
import {
  toastError,
  toastErrorOption,
  toastSuccess,
} from '~/client/util/toastr';
import { useSWRxApiToken } from '~/stores/personal-settings';
import { toArrayIfNot } from '~/utils/array-utils';

export const ApiTokenSettings = React.memo((): JSX.Element => {
  const { t } = useTranslation();
  const {
    data: apiToken,
    isLoading,
    error,
    mutate: mutateApiToken,
  } = useSWRxApiToken();

  useEffect(() => {
    if (error == null) {
      return;
    }
    // apiv3 rejects with an empty array when the response lists no errors
    const message =
      toArrayIfNot(error).length > 0
        ? error
        : t('toaster.fetch_failed', {
            target: t('Current API Token'),
            ns: 'commons',
          });
    // a retry of the same request must not stack another toast
    toastError(message, { ...toastErrorOption, toastId: 'api-token-load' });
  }, [error, t]);

  // "not issued" is a claim about the account, so it needs a successful response
  const isNotIssued = !isLoading && error == null && apiToken == null;

  const submitHandler = useCallback(async () => {
    try {
      await apiv3Put('/personal-setting/api-token');
      mutateApiToken();

      toastSuccess(
        t('toaster.update_successed', {
          target: t('page_me_apitoken.api_token'),
          ns: 'commons',
        }),
      );
    } catch (err) {
      toastError(err);
    }
  }, [mutateApiToken, t]);

  return (
    <>
      <div className="row mb-3">
        <label
          htmlFor="apiToken"
          className="col-md-3 text-md-end col-form-label"
        >
          {t('Current API Token')}
        </label>
        <div className="col-md-6">
          {apiToken != null && (
            <input
              data-testid="grw-api-settings-input"
              data-vrt-blackout
              className="form-control"
              type="text"
              name="apiToken"
              value={apiToken}
              readOnly
            />
          )}
          {isNotIssued && <p>{t('page_me_apitoken.notice.apitoken_issued')}</p>}
        </div>
      </div>

      <div className="row">
        <div className="offset-lg-2 col-lg-7">
          <p className="alert alert-warning">
            {t('page_me_apitoken.notice.update_token1')}
            <br />
            {t('page_me_apitoken.notice.update_token2')}
          </p>
        </div>
      </div>

      <div className="row my-3">
        <div className="offset-4 col-5">
          <button
            data-testid="grw-api-settings-update-button"
            type="button"
            className="btn btn-primary text-nowrap"
            onClick={submitHandler}
            disabled={isLoading}
          >
            {t('Update API Token')}
          </button>
        </div>
      </div>
    </>
  );
});
