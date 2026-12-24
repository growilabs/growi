// @vitest-environment happy-dom

import { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { toastError, toastSuccess } from '~/client/util/toastr';

import type {
  ReextractErrorCode,
  ReextractResult,
} from '../../utils/reextract-result';
import { ReextractButton } from './ReextractButton';

const trigger = vi.hoisted(() => vi.fn());

vi.mock('~/client/util/toastr', () => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));
// Same contract as the real hook: isMutating is true while trigger() is pending.
vi.mock('../../hooks/use-attachment-reextract', () => ({
  useAttachmentReextract: () => {
    const [isMutating, setIsMutating] = useState(false);
    const run = async (attachmentId: string) => {
      setIsMutating(true);
      try {
        return await trigger(attachmentId);
      } finally {
        setIsMutating(false);
      }
    };
    return { trigger: run, isMutating };
  },
}));
// Render i18n keys verbatim so assertions target which message is shown, not its copy.
vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

const failedKinds = [
  'unsupported',
  'tooLarge',
  'timeout',
  'serviceBusy',
  'serviceUnreachable',
  'encrypted',
  'resourceLimit',
  'failed',
] as const;

const errorCodes: readonly ReextractErrorCode[] = [
  'notfound_or_forbidden',
  'reextract_timeout',
  'reextract_failed',
  'feature_disabled',
  'too_many_requests',
  'unknown',
];

const clickButton = async () => {
  await userEvent.click(screen.getByRole('button'));
};

describe('ReextractButton', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('triggers the re-extraction of its attachment', async () => {
    trigger.mockResolvedValue({ ok: true, kind: 'success' });
    render(<ReextractButton attachmentId="att-1" />);

    await clickButton();

    expect(trigger).toHaveBeenCalledWith('att-1');
  });

  it('shows a success toast when the extraction succeeded', async () => {
    trigger.mockResolvedValue({ ok: true, kind: 'success' });
    render(<ReextractButton attachmentId="att-1" />);

    await clickButton();

    expect(toastSuccess).toHaveBeenCalledWith('attachment_reextract.success');
    expect(toastError).not.toHaveBeenCalled();
  });

  it.each(
    failedKinds,
  )('shows the error toast for the %s outcome', async (kind) => {
    trigger.mockResolvedValue({ ok: true, kind } satisfies ReextractResult);
    render(<ReextractButton attachmentId="att-1" />);

    await clickButton();

    expect(toastError).toHaveBeenCalledWith(
      `attachment_reextract.outcome.${kind}`,
    );
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it.each(
    errorCodes,
  )('shows the error toast for the %s error', async (code) => {
    trigger.mockResolvedValue({ ok: false, code } satisfies ReextractResult);
    render(<ReextractButton attachmentId="att-1" />);

    await clickButton();

    expect(toastError).toHaveBeenCalledWith(
      `attachment_reextract.error.${code}`,
    );
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it('is disabled while processing and ignores further clicks, then recovers', async () => {
    let resolve: (result: ReextractResult) => void = () => {};
    trigger.mockReturnValue(
      new Promise<ReextractResult>((r) => {
        resolve = r;
      }),
    );
    render(<ReextractButton attachmentId="att-1" />);

    await clickButton();
    const button = screen.getByRole('button', {
      name: 'attachment_reextract.processing',
    });
    expect(button).toBeDisabled();

    await userEvent.click(button);
    expect(trigger).toHaveBeenCalledTimes(1);

    resolve({ ok: true, kind: 'success' });
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'attachment_reextract.button' }),
      ).toBeEnabled(),
    );
  });
});
