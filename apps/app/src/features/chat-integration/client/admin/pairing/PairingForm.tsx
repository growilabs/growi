import { type JSX, useCallback, useState } from 'react';
import { useTranslation } from 'next-i18next';
import { ModalBody } from 'reactstrap';

import { apiv3Post } from '~/client/util/apiv3-client';
import { toastSuccess } from '~/client/util/toastr';
import { useAppTitle, useSiteUrl } from '~/states/global';

import { PairingFailureAlert } from './PairingFailureAlert';
import { PairingField } from './PairingField';
import type { PairingFailure, PairingOutcome } from './types';
import { usePairingFailureView } from './use-pairing-failure-view';

interface PairingFormState {
  readonly registrationCode: string;
  readonly proxyUri: string;
  readonly growiUri: string;
  readonly growiLabel: string;
}

/** What to tell the administrator: a known failed outcome, or a failure that produced no outcome (e.g. the request itself failed). */
type FailureNotice =
  | { readonly kind: 'outcome'; readonly failure: PairingFailure }
  | { readonly kind: 'no-outcome' };

const PROXY_URI_EXAMPLE = 'https://chat-proxy.example.com';
const GROWI_URI_EXAMPLE = 'https://wiki.example.com';
const KEY = 'chat_integration.pairing';

/**
 * Pairing form: paste a registration code the proxy issued. Rendered inside
 * `PairingSection`'s modal, so its state (including the failure notice) is
 * dropped whenever the modal closes.
 */
export const PairingForm = ({
  encryptionConfigured,
  onPaired,
  onCancel,
}: {
  encryptionConfigured: boolean;
  onPaired: () => void;
  onCancel: () => void;
}): JSX.Element => {
  const { t } = useTranslation('admin');
  const siteUrl = useSiteUrl();
  const appTitle = useAppTitle();
  const describeFailure = usePairingFailureView();

  const [form, setForm] = useState<PairingFormState>(() => ({
    registrationCode: '',
    proxyUri: '',
    growiUri: siteUrl ?? '',
    growiLabel: appTitle,
  }));
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [notice, setNotice] = useState<FailureNotice | null>(null);

  const handleChange = useCallback(
    (field: keyof PairingFormState) => (value: string) => {
      setForm((prev) => ({ ...prev, [field]: value }));
    },
    [],
  );

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setNotice(null);
      setIsSubmitting(true);
      try {
        const res = await apiv3Post<PairingOutcome>(
          '/chat-integration/admin/pairing',
          form,
        );
        const outcome = res.data;
        if (outcome.status === 'paired') {
          toastSuccess(t(`${KEY}.success`));
          onPaired();
        } else {
          setNotice({ kind: 'outcome', failure: outcome });
        }
      } catch {
        setNotice({ kind: 'no-outcome' });
      } finally {
        setIsSubmitting(false);
      }
    },
    [form, onPaired, t],
  );

  const failureView =
    notice?.kind === 'outcome' ? describeFailure(notice.failure) : null;

  return (
    <form onSubmit={handleSubmit}>
      <ModalBody>
        {failureView != null && (
          <PairingFailureAlert
            title={failureView.title}
            steps={failureView.steps}
          />
        )}
        {notice?.kind === 'no-outcome' && (
          <PairingFailureAlert title={t(`${KEY}.generic_failure`)} />
        )}
        <PairingField
          label={t(`${KEY}.registration_code.label`)}
          hint={t(`${KEY}.registration_code.hint`)}
          placeholder={t(`${KEY}.registration_code.placeholder`)}
          value={form.registrationCode}
          onChange={handleChange('registrationCode')}
        />
        <PairingField
          label={t(`${KEY}.proxy_uri.label`)}
          hint={t(`${KEY}.proxy_uri.hint`)}
          placeholder={PROXY_URI_EXAMPLE}
          value={form.proxyUri}
          onChange={handleChange('proxyUri')}
        />
        <PairingField
          label={t(`${KEY}.growi_uri.label`)}
          hint={t(`${KEY}.growi_uri.hint`)}
          placeholder={GROWI_URI_EXAMPLE}
          value={form.growiUri}
          onChange={handleChange('growiUri')}
        />
        <PairingField
          label={t(`${KEY}.growi_label.label`)}
          hint={t(`${KEY}.growi_label.hint`)}
          placeholder={t(`${KEY}.growi_label.placeholder`)}
          value={form.growiLabel}
          onChange={handleChange('growiLabel')}
          isLast
        />
      </ModalBody>
      <div className="modal-footer">
        <button
          type="button"
          className="btn btn-outline-secondary"
          onClick={onCancel}
          disabled={isSubmitting}
        >
          {t(`${KEY}.cancel`)}
        </button>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={!encryptionConfigured || isSubmitting}
        >
          {t(isSubmitting ? `${KEY}.submitting` : `${KEY}.submit`)}
        </button>
      </div>
    </form>
  );
};
