import type { VaultInstruction as Instruction } from '@growi/core/dist/interfaces/vault';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));

vi.mock('~/features/growi-vault/server/models/vault-instruction', () => ({
  VaultInstruction: {
    create: vi.fn(),
  },
}));

vi.mock('~/utils/logger', () => ({
  default: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn,
    error: vi.fn(),
  }),
}));

const getCreateSpy = async () => {
  const { VaultInstruction } = await import(
    '~/features/growi-vault/server/models/vault-instruction'
  );
  return vi.mocked(VaultInstruction.create);
};

const instructions: Instruction[] = [
  { op: 'place-pages', payload: { pageIds: ['p1', 'p2'] } },
  {
    op: 'reconcile',
    payload: {
      runId: 'run-1',
      scope: { kind: 'subtree', pagePath: '/a' },
      maxPages: null,
    },
  },
  { op: 'rebuild', payload: { runId: 'run-2' } },
];

describe('writeInstruction', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    (await getCreateSpy()).mockResolvedValue({} as never);
  });

  it.each(
    instructions,
  )('writes a $op instruction with its payload and an issuedAt', async (instruction) => {
    const { writeInstruction } = await import('./vault-instruction-writer');
    const createSpy = await getCreateSpy();

    await expect(writeInstruction(instruction)).resolves.toBe(true);

    expect(createSpy).toHaveBeenCalledOnce();
    const written = createSpy.mock.calls[0][0];
    expect(written).toMatchObject({
      op: instruction.op,
      payload: instruction.payload,
    });
    expect(written).toHaveProperty('issuedAt', expect.any(Date));
  });

  it('retries once when the first write fails, and succeeds', async () => {
    const { writeInstruction } = await import('./vault-instruction-writer');
    const createSpy = await getCreateSpy();
    createSpy
      .mockRejectedValueOnce(new Error('transient'))
      .mockResolvedValueOnce({} as never);

    await expect(writeInstruction(instructions[0])).resolves.toBe(true);

    expect(createSpy).toHaveBeenCalledTimes(2);
  });

  it('gives up with false and logs after the second failure', async () => {
    const { writeInstruction } = await import('./vault-instruction-writer');
    const createSpy = await getCreateSpy();
    createSpy.mockRejectedValue(new Error('db down'));

    await expect(writeInstruction(instructions[2])).resolves.toBe(false);

    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
