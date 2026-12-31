import type { JSX } from 'react';
import { useId, useState } from 'react';
import { useTranslation } from 'next-i18next';
import { Alert, Button, FormGroup, Input, Label } from 'reactstrap';

import { toastError, toastSuccess } from '~/client/util/toastr';
import { useSiteUrl } from '~/states/global';

import { MCP_ENDPOINT_PATH } from '../../interfaces/mcp-settings';
import { useMcpSettings } from './use-mcp-settings';

/**
 * MCP section of the AI admin page. It is independent of the AI settings form
 * and of the AI readiness state, so it stays operable when AI is unconfigured.
 */
export const McpSettings = (): JSX.Element | null => {
  const { t } = useTranslation('admin');
  const siteUrl = useSiteUrl();
  const { data, error, mutate, save } = useMcpSettings();
  const switchId = useId();

  // `null` means "no edit yet": the switch follows the saved value.
  const [draft, setDraft] = useState<boolean | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  if (data == null) {
    // Still loading: render nothing rather than an empty frame.
    if (error == null) {
      return null;
    }
    return (
      <section className="mt-5">
        <h2 className="fs-3 fw-bold border-bottom pb-2 mb-3">
          {t('mcp_settings.heading')}
        </h2>
        <Alert color="danger" className="mb-3">
          {t('mcp_settings.load_failed')}
        </Alert>
        <Button color="secondary" outline onClick={() => mutate()}>
          {t('mcp_settings.retry')}
        </Button>
      </section>
    );
  }

  const isSiteUrlSet = siteUrl != null && siteUrl !== '';
  const endpointUrl = isSiteUrlSet
    ? `${siteUrl.replace(/\/$/, '')}${MCP_ENDPOINT_PATH}`
    : null;

  const handleUpdate = async (): Promise<void> => {
    if (draft == null) {
      return;
    }
    setIsSaving(true);
    try {
      await save({ mcpEnabled: draft });
      setDraft(null);
      toastSuccess(t('mcp_settings.save_success'));
    } catch (err) {
      toastError(err as Error);
    } finally {
      setIsSaving(false);
    }
  };

  const handleCopy = async (): Promise<void> => {
    if (endpointUrl == null) {
      return;
    }
    try {
      await navigator.clipboard.writeText(endpointUrl);
      toastSuccess(t('mcp_settings.copied'));
    } catch (_err) {
      toastError(t('mcp_settings.copy_failed'));
    }
  };

  return (
    <section className="mt-5">
      <h2 className="fs-3 fw-bold border-bottom pb-2 mb-3">
        {t('mcp_settings.heading')}
      </h2>

      {!isSiteUrlSet && (
        <Alert color="warning" className="mb-3">
          {t('mcp_settings.site_url_warning')}{' '}
          <a href="/admin/app">
            {t('headers.app_settings', { ns: 'commons' })}
          </a>
        </Alert>
      )}

      <FormGroup switch className="mb-1">
        <Input
          id={switchId}
          type="switch"
          role="switch"
          checked={draft ?? data.mcpEnabled}
          onChange={(e) => setDraft(e.target.checked)}
        />
        <Label htmlFor={switchId} className="ms-2 fw-bold">
          {t('mcp_settings.enabled_label')}
        </Label>
      </FormGroup>

      {endpointUrl != null && (
        <div className="mb-3">
          <Label className="form-label fw-bold mb-1">
            {t('mcp_settings.endpoint_url_label')}
          </Label>
          <div className="input-group">
            <input
              type="text"
              className="form-control font-monospace"
              value={endpointUrl}
              readOnly
              onFocus={(e) => e.currentTarget.select()}
              aria-label={t('mcp_settings.endpoint_url_label')}
            />
            <Button
              color="secondary"
              outline
              onClick={handleCopy}
              aria-label={t('mcp_settings.copy_button')}
            >
              <span className="material-symbols-outlined align-middle">
                content_copy
              </span>
            </Button>
          </div>
          {/* Follows the saved value: the endpoint answers only once saved. */}
          {!data.mcpEnabled && (
            <p className="form-text text-muted mt-1 mb-0">
              {t('mcp_settings.disabled_note')}
            </p>
          )}
        </div>
      )}

      <Button
        color="primary"
        onClick={handleUpdate}
        disabled={isSaving || (draft ?? data.mcpEnabled) === data.mcpEnabled}
      >
        {t('mcp_settings.update')}
      </Button>
    </section>
  );
};
