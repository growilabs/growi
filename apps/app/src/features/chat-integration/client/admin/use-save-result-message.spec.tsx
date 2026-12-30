import { renderHook } from '@testing-library/react';

import type { SaveSettingsOutcome } from './types';
import { useSaveResultMessage } from './use-save-result-message';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const renderMessages = () =>
  renderHook(() => useSaveResultMessage()).result.current;

describe('useSaveResultMessage', () => {
  describe('describeSaved', () => {
    it('describes a save that also reached the chat service as a plain success', () => {
      const outcome: SaveSettingsOutcome = {
        status: 'saved',
        version: 3,
        push: { ok: true },
      };
      expect(renderMessages().describeSaved(outcome)).toBe(
        'chat_integration.save_result.saved',
      );
    });

    it('describes a save that is not yet reflected as a distinct sentence from success', () => {
      const delayed: SaveSettingsOutcome = {
        status: 'saved',
        version: 3,
        push: { ok: false, reason: 'proxy-detail-must-not-appear' },
      };
      const { describeSaved } = renderMessages();
      expect(describeSaved(delayed)).toBe(
        'chat_integration.save_result.saved_not_yet_reflected',
      );
      expect(describeSaved(delayed)).not.toBe(
        describeSaved({ status: 'saved', version: 3, push: { ok: true } }),
      );
    });
  });

  describe('describeSaveFailure', () => {
    it.each([
      ['save-conflict', 'chat_integration.save_result.failure.save_conflict'],
      [
        'invalid-settings',
        'chat_integration.save_result.failure.invalid_settings',
      ],
      [
        'relation-not-found',
        'chat_integration.save_result.failure.relation_not_found',
      ],
    ])('maps the error code %s to its own sentence', (code, key) => {
      expect(renderMessages().describeSaveFailure(code)).toBe(key);
    });

    it.each([
      ['an unknown code', 'something-new'],
      ['no code', undefined],
    ])('falls back to the generic failure sentence for %s', (_label, code) => {
      expect(renderMessages().describeSaveFailure(code)).toBe(
        'chat_integration.save_result.failure.generic',
      );
    });
  });
});
