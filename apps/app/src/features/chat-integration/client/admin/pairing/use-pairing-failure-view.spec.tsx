import { renderHook } from '@testing-library/react';

import type { PairingFailure } from './types';
import { usePairingFailureView } from './use-pairing-failure-view';

// Echo the key and any interpolation values so a test can see what text would be built
vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options == null ? key : `${key}|${JSON.stringify(options)}`,
  }),
}));

const describeFailure = (failure: PairingFailure) => {
  const { result } = renderHook(() => usePairingFailureView());
  return result.current(failure);
};

describe('usePairingFailureView', () => {
  it('describes an expired registration code with a heading and the step of issuing a new code', () => {
    const view = describeFailure({ status: 'code-expired' });
    expect(view.title).toBe(
      'chat_integration.pairing_failure.code_expired.title',
    );
    expect(view.steps).toEqual([
      'chat_integration.pairing_failure.code_expired.step_reissue',
    ]);
  });

  it('describes an unverifiable ownership with the three check points in order', () => {
    const view = describeFailure({
      status: 'ownership-unverified',
      detail: 'proxy-detail-must-not-appear',
    });
    expect(view.title).toBe(
      'chat_integration.pairing_failure.ownership_unverified.title',
    );
    expect(view.steps).toEqual([
      'chat_integration.pairing_failure.ownership_unverified.step_reachable_url',
      'chat_integration.pairing_failure.ownership_unverified.step_running_and_certificate',
      'chat_integration.pairing_failure.ownership_unverified.step_allow_list',
    ]);
  });

  it('never uses the detail returned by the proxy when ownership cannot be verified', () => {
    const detail = 'proxy-detail-must-not-appear';
    const view = describeFailure({ status: 'ownership-unverified', detail });
    expect(JSON.stringify(view)).not.toContain(detail);
  });

  it('adds the failure kind as a supplementary note when the proxy is unreachable', () => {
    const view = describeFailure({
      status: 'call-failed',
      reason: 'ECONNREFUSED',
    });
    expect(view.title).toBe(
      'chat_integration.pairing_failure.call_failed.title|{"reason":"ECONNREFUSED"}',
    );
    expect(view.steps).toEqual([
      'chat_integration.pairing_failure.call_failed.step_check_url',
      'chat_integration.pairing_failure.call_failed.step_check_running',
    ]);
  });

  it('always includes the list check and the unregister step when already connected', () => {
    const view = describeFailure({
      status: 'already-paired',
      detail: 'proxy-detail-must-not-appear',
    });
    expect(view.title).toBe(
      'chat_integration.pairing_failure.already_paired.title',
    );
    expect(view.steps).toEqual([
      'chat_integration.pairing_failure.already_paired.step_check_list',
      'chat_integration.pairing_failure.already_paired.step_unregister',
    ]);
  });

  it('describes an identifier that already exists with the list check', () => {
    const view = describeFailure({
      status: 'relation-already-known',
      relationId: 'rel-1',
    });
    expect(view.title).toBe(
      'chat_integration.pairing_failure.relation_already_known.title',
    );
    expect(view.steps).toEqual([
      'chat_integration.pairing_failure.relation_already_known.step_check_list',
    ]);
  });

  it('describes an unconfigured encryption key with the step of following the notice on the screen', () => {
    const view = describeFailure({ status: 'key-encryption-unconfigured' });
    expect(view.title).toBe(
      'chat_integration.pairing_failure.key_encryption_unconfigured.title',
    );
    expect(view.steps).toEqual([
      'chat_integration.pairing_failure.key_encryption_unconfigured.step_follow_notice',
    ]);
  });
});
