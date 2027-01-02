import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';
import { describe, expect, it } from 'vitest';

import type { BootstrapState } from '../models/vault-sync-state';
import { decideReadiness } from './vault-readiness';

describe('decideReadiness', () => {
  it('is ready when bootstrap is done and the content format is current', () => {
    expect(
      decideReadiness({
        bootstrapState: 'done',
        contentFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      }),
    ).toEqual({ kind: 'ready' });
  });

  it.each<BootstrapState>([
    'pending',
    'running',
    'failed',
  ])('reports bootstrap-not-done with the state when bootstrap is %s', (state) => {
    expect(
      decideReadiness({
        bootstrapState: state,
        contentFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      }),
    ).toEqual({ kind: 'bootstrap-not-done', state });
  });

  it('treats a missing bootstrap state as pending', () => {
    expect(
      decideReadiness({
        bootstrapState: null,
        contentFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      }),
    ).toEqual({ kind: 'bootstrap-not-done', state: 'pending' });
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an older version', VAULT_PLACEMENT_FORMAT_VERSION - 1],
    ['a newer version', VAULT_PLACEMENT_FORMAT_VERSION + 1],
  ])('requires a rebuild when the content format version is %s', (_, v) => {
    expect(
      decideReadiness({ bootstrapState: 'done', contentFormatVersion: v }),
    ).toEqual({ kind: 'rebuild-required' });
  });

  it.each<BootstrapState>([
    'running',
    'verifying',
  ])('reports a rebuild in flight (%s) ahead of the format version, which only the rebuild writes', (state) => {
    expect(
      decideReadiness({ bootstrapState: state, contentFormatVersion: null }),
    ).toEqual({ kind: 'bootstrap-not-done', state });
  });

  it.each<BootstrapState>([
    'pending',
    'failed',
    'done',
  ])('puts rebuild-required ahead of a bootstrap that is %s', (state) => {
    expect(
      decideReadiness({ bootstrapState: state, contentFormatVersion: null }),
    ).toEqual({ kind: 'rebuild-required' });
  });
});
