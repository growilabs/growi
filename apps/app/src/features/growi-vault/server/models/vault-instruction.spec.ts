import { describe, expect, it } from 'vitest';

import { VaultInstruction } from './vault-instruction';

describe('VaultInstruction model', () => {
  it('creates instructions with abandonedAt set to null', () => {
    const instruction = new VaultInstruction({
      op: 'reset-all',
      payload: {},
    });

    expect(instruction.abandonedAt).toBeNull();
  });
});
