import { type JSX, useCallback, useEffect, useId, useState } from 'react';
import { LoadingSpinner } from '@growi/ui/dist/components';
import { useTranslation } from 'next-i18next';

import { ConfirmModal } from '~/client/components/Admin/App/ConfirmModal';
import { toastError, toastSuccess } from '~/client/util/toastr';

import type {
  AttachmentSearchConfig,
  AttachmentSearchConfigUpdate,
} from '../../../interfaces/attachment-search';
import { useSWRxAttachmentSearchConfig } from '../../hooks/use-swrx-attachment-search-config';
import { hasErrorCode } from '../../utils/api-error-code';
import {
  buildConfigUpdate,
  type ConfigFormErrorCode,
  type ConfigFormValues,
  MAX_FILE_SIZE_BYTES_MAX,
  MAX_FILE_SIZE_BYTES_MIN,
  shouldShowReindexGuidance,
  TIMEOUT_MS_MAX,
  TIMEOUT_MS_MIN,
  validateConfigForm,
} from '../../utils/attachment-search-config-form';

const K = 'attachment_full_text_search';

const BYTES_PER_MIB = 1024 * 1024;

const toFormValues = (config: AttachmentSearchConfig): ConfigFormValues => ({
  extractorUri: config.extractorUri ?? '',
  extractorTokenInput: '',
  timeoutMs: String(config.timeoutMs),
  maxFileSizeBytes: String(config.maxFileSizeBytes),
});

const toMibText = (rawBytes: string): string => {
  const trimmed = rawBytes.trim();
  if (!/^\d+$/.test(trimmed)) {
    return '-';
  }
  return String(Math.round((Number(trimmed) / BYTES_PER_MIB) * 100) / 100);
};

type FieldErrorProps = {
  readonly code: ConfigFormErrorCode | undefined;
  readonly range?: { readonly min: number; readonly max: number };
};

const FieldError = ({ code, range }: FieldErrorProps): JSX.Element | null => {
  const { t } = useTranslation('admin');
  if (code == null) {
    return null;
  }
  return (
    <div className="invalid-feedback d-block">
      {t(`${K}.validation.${code}`, range)}
    </div>
  );
};

type SettingsFormProps = {
  readonly config: AttachmentSearchConfig;
  readonly update: (body: AttachmentSearchConfigUpdate) => Promise<void>;
  readonly rebuildSectionHref: string;
};

const SettingsForm = (props: SettingsFormProps): JSX.Element => {
  const { config, update, rebuildSectionHref } = props;
  const { t } = useTranslation('admin');
  const idPrefix = useId();

  const [values, setValues] = useState<ConfigFormValues>(() =>
    toFormValues(config),
  );
  const [isUriRejectedByServer, setUriRejectedByServer] = useState(false);
  const [isSubmitting, setSubmitting] = useState(false);
  const [isDeleteModalOpen, setDeleteModalOpen] = useState(false);
  // The config as it was when a save was made while the feature was disabled
  const [guidanceBaseline, setGuidanceBaseline] =
    useState<AttachmentSearchConfig | null>(null);

  // Re-seeds whenever the fetched config changes (SWR keeps the reference
  // while it is equal), so a refetch never leaves stale values to be saved
  // back. The rejected-URI flag belongs to the URI being replaced.
  useEffect(() => {
    setValues(toFormValues(config));
    setUriRejectedByServer(false);
  }, [config]);

  const isLocked = config.useOnlyEnvVars;
  const shownValues = isLocked ? toFormValues(config) : values;
  const errors = isLocked ? {} : validateConfigForm(values);
  const uriError =
    errors.extractorUri ?? (isUriRejectedByServer ? 'invalid_uri' : undefined);
  const canSave =
    Object.keys(errors).length === 0 && !isUriRejectedByServer && !isSubmitting;
  const showsGuidance =
    guidanceBaseline != null &&
    shouldShowReindexGuidance(guidanceBaseline, config);

  const changeValue = (key: keyof ConfigFormValues, value: string): void => {
    setValues((prev) => ({ ...prev, [key]: value }));
    if (key === 'extractorUri') {
      setUriRejectedByServer(false);
    }
  };

  const submit = useCallback(
    async (
      body: AttachmentSearchConfigUpdate,
      successMessage: string,
    ): Promise<void> => {
      const before = config;
      setSubmitting(true);
      try {
        await update(body);
        setValues((prev) => ({ ...prev, extractorTokenInput: '' }));
        if (!before.isAttachmentFullTextSearchEnabled) {
          setGuidanceBaseline(before);
        }
        toastSuccess(successMessage);
      } catch (err) {
        if (hasErrorCode(err, 'invalid_extractor_uri')) {
          setUriRejectedByServer(true);
        } else if (hasErrorCode(err, 'config_locked_by_env_vars')) {
          toastError(t(`${K}.config_locked_by_env_vars`));
        } else {
          toastError(t(`${K}.save_failed`));
        }
      } finally {
        setSubmitting(false);
      }
    },
    [config, update, t],
  );

  const save = useCallback(
    () => submit(buildConfigUpdate(values), t(`${K}.saved`)),
    [submit, values, t],
  );

  const deleteToken = useCallback(async () => {
    setDeleteModalOpen(false);
    await submit({ extractorToken: null }, t(`${K}.token_deleted`));
  }, [submit, t]);

  const uriId = `${idPrefix}-uri`;
  const tokenId = `${idPrefix}-token`;
  const timeoutId = `${idPrefix}-timeout`;
  const sizeId = `${idPrefix}-size`;

  return (
    <>
      <p className="text-muted">{t(`${K}.description`)}</p>

      {isLocked && (
        <div className="alert alert-info">
          <p className="mb-1 fw-bold">{t(`${K}.managed_by_env_vars`)}</p>
          <p className="mb-0">{t(`${K}.managed_by_env_vars_description`)}</p>
        </div>
      )}

      {showsGuidance && (
        <div className="alert alert-warning">
          <p className="mb-1">{t(`${K}.reindex_guidance`)}</p>
          <a href={rebuildSectionHref}>{t(`${K}.reindex_guidance_action`)}</a>
        </div>
      )}

      <div className="row mb-3">
        <label
          className="text-start text-md-end col-md-3 col-form-label"
          htmlFor={uriId}
        >
          {t(`${K}.extractor_uri`)}
        </label>
        <div className="col-md-6">
          <input
            id={uriId}
            type="url"
            className={`form-control ${uriError != null ? 'is-invalid' : ''}`}
            placeholder={t(`${K}.extractor_uri_placeholder`)}
            value={shownValues.extractorUri}
            disabled={isLocked}
            onChange={(e) => changeValue('extractorUri', e.target.value)}
          />
          <FieldError code={uriError} />
        </div>
      </div>

      <div className="row mb-3">
        {isLocked ? (
          <div className="text-start text-md-end col-md-3 col-form-label">
            {t(`${K}.extractor_token`)}
          </div>
        ) : (
          <label
            className="text-start text-md-end col-md-3 col-form-label"
            htmlFor={tokenId}
          >
            {t(`${K}.extractor_token`)}
          </label>
        )}
        <div className="col-md-6">
          {!isLocked && (
            <input
              id={tokenId}
              type="password"
              // Keeps the browser from filling in the admin's login password,
              // which would silently replace the stored token on save.
              autoComplete="new-password"
              className="form-control"
              placeholder={t(`${K}.extractor_token_placeholder`)}
              value={values.extractorTokenInput}
              onChange={(e) =>
                changeValue('extractorTokenInput', e.target.value)
              }
            />
          )}
          <div className="form-text d-flex align-items-center gap-2">
            <span>
              {t(
                config.hasExtractorToken
                  ? `${K}.token_set`
                  : `${K}.token_not_set`,
              )}
            </span>
            {!isLocked && config.hasExtractorToken && (
              <button
                type="button"
                className="btn btn-sm btn-outline-danger"
                disabled={isSubmitting}
                onClick={() => setDeleteModalOpen(true)}
              >
                {t(`${K}.delete_token`)}
              </button>
            )}
          </div>
          {!isLocked && <p className="form-text">{t(`${K}.token_help`)}</p>}
        </div>
      </div>

      <div className="row mb-3">
        <label
          className="text-start text-md-end col-md-3 col-form-label"
          htmlFor={timeoutId}
        >
          {t(`${K}.timeout_ms`)}
        </label>
        <div className="col-md-3">
          <input
            id={timeoutId}
            type="text"
            inputMode="numeric"
            className={`form-control ${errors.timeoutMs != null ? 'is-invalid' : ''}`}
            value={shownValues.timeoutMs}
            disabled={isLocked}
            onChange={(e) => changeValue('timeoutMs', e.target.value)}
          />
          <FieldError
            code={errors.timeoutMs}
            range={{ min: TIMEOUT_MS_MIN, max: TIMEOUT_MS_MAX }}
          />
          <p className="form-text">{t(`${K}.timeout_ms_help`)}</p>
        </div>
      </div>

      <div className="row mb-3">
        <label
          className="text-start text-md-end col-md-3 col-form-label"
          htmlFor={sizeId}
        >
          {t(`${K}.max_file_size_bytes`)}
        </label>
        <div className="col-md-4">
          <div className="input-group">
            <input
              id={sizeId}
              type="text"
              inputMode="numeric"
              className={`form-control ${errors.maxFileSizeBytes != null ? 'is-invalid' : ''}`}
              value={shownValues.maxFileSizeBytes}
              disabled={isLocked}
              onChange={(e) => changeValue('maxFileSizeBytes', e.target.value)}
            />
            <span className="input-group-text">
              {t(`${K}.max_file_size_in_mib`, {
                mib: toMibText(shownValues.maxFileSizeBytes),
              })}
            </span>
          </div>
          <FieldError
            code={errors.maxFileSizeBytes}
            range={{
              min: MAX_FILE_SIZE_BYTES_MIN,
              max: MAX_FILE_SIZE_BYTES_MAX,
            }}
          />
          <p className="form-text">
            {t(`${K}.max_file_size_bytes_help`, {
              mib: toMibText(String(MAX_FILE_SIZE_BYTES_MAX)),
            })}
          </p>
        </div>
      </div>

      {!isLocked && (
        <div className="row my-3">
          <div className="col-md-3" />
          <div className="col-md-9">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!canSave}
              onClick={save}
            >
              {t(`${K}.save`)}
            </button>
          </div>
        </div>
      )}

      <ConfirmModal
        isModalOpen={isDeleteModalOpen}
        warningMessage={t(`${K}.delete_token_confirm`)}
        supplymentaryMessage={null}
        confirmButtonTitle={t(`${K}.delete_token`)}
        onConfirm={deleteToken}
        onCancel={() => setDeleteModalOpen(false)}
      />
    </>
  );
};

type AttachmentSearchSettingsProps = {
  /** Link target of the reindex guidance: the rebuild section on the same page */
  readonly rebuildSectionHref: string;
};

export const AttachmentSearchSettings = (
  props: AttachmentSearchSettingsProps,
): JSX.Element => {
  const { t } = useTranslation('admin');
  const { data, error, update } = useSWRxAttachmentSearchConfig();

  if (data == null) {
    // `error` is an apiv3 ErrorV3 array, not an Error, so its message is not shown
    return error != null ? (
      <div className="alert alert-danger">{t(`${K}.load_failed`)}</div>
    ) : (
      <div className="text-muted text-center">
        <LoadingSpinner className="me-1 fs-3" />
      </div>
    );
  }

  return (
    <SettingsForm
      config={data}
      update={update}
      rebuildSectionHref={props.rebuildSectionHref}
    />
  );
};
