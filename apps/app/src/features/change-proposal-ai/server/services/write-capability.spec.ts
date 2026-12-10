import type { CreatableOperationType } from '~/features/change-proposal/interfaces';

import {
  decideWriteCapability,
  type WriteCapabilityAccessToken,
} from './write-capability';

const ALL_TYPES: readonly CreatableOperationType[] = ['edit', 'create', 'move'];

const decide = (
  overrides: {
    isEnabled?: boolean;
    enabledOperationTypes?: ReadonlySet<CreatableOperationType>;
    readOnly?: boolean;
    accessToken?: WriteCapabilityAccessToken;
  } = {},
) =>
  decideWriteCapability({
    settings: {
      isEnabled: overrides.isEnabled ?? true,
      enabledOperationTypes:
        overrides.enabledOperationTypes ?? new Set(ALL_TYPES),
    },
    user: { readOnly: overrides.readOnly ?? false },
    accessToken: overrides.accessToken ?? { kind: 'none' },
  });

describe('decideWriteCapability', () => {
  it('offers the tool with the enabled operation types when every condition holds', () => {
    const enabled = new Set(ALL_TYPES);
    expect(decide({ enabledOperationTypes: enabled })).toEqual({
      offered: true,
      enabledOperationTypes: enabled,
    });
  });

  it('offers only the operation types the admin enabled', () => {
    const only = new Set([ALL_TYPES[0]]);
    expect(decide({ enabledOperationTypes: only })).toEqual({
      offered: true,
      enabledOperationTypes: only,
    });
  });

  it('does not offer the tool when the feature is disabled', () => {
    expect(decide({ isEnabled: false })).toEqual({
      offered: false,
      reason: 'feature-disabled',
    });
  });

  it('does not offer the tool when no operation type is enabled', () => {
    expect(decide({ enabledOperationTypes: new Set() })).toEqual({
      offered: false,
      reason: 'feature-disabled',
    });
  });

  it('reports the feature as disabled even for a read-only user', () => {
    expect(decide({ isEnabled: false, readOnly: true })).toEqual({
      offered: false,
      reason: 'feature-disabled',
    });
  });

  it('does not offer the tool to a read-only user', () => {
    expect(decide({ readOnly: true })).toEqual({
      offered: false,
      reason: 'not-allowed-for-this-run',
    });
  });

  it('does not offer the tool to a scoped token without the page write scope', () => {
    expect(
      decide({ accessToken: { kind: 'scoped', hasPageWriteScope: false } }),
    ).toEqual({ offered: false, reason: 'not-allowed-for-this-run' });
  });

  it('offers the tool to a scoped token with the page write scope', () => {
    expect(
      decide({ accessToken: { kind: 'scoped', hasPageWriteScope: true } })
        .offered,
    ).toBe(true);
  });

  it('does not restrict a legacy API token', () => {
    expect(decide({ accessToken: { kind: 'legacy' } }).offered).toBe(true);
  });
});
