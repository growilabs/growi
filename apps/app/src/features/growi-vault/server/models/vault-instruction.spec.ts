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

  describe('placement ops', () => {
    it('accepts place-pages with its pageIds', () => {
      const instruction = new VaultInstruction({
        op: 'place-pages',
        payload: { pageIds: ['p1', 'p2'] },
      });

      expect(instruction.validateSync()).toBeUndefined();
      expect(instruction.toObject().payload.pageIds).toEqual(['p1', 'p2']);
    });

    it('accepts reconcile with a runId, a scope and maxPages', () => {
      const instruction = new VaultInstruction({
        op: 'reconcile',
        payload: {
          runId: 'run-1',
          scope: { kind: 'subtree', pagePath: '/a' },
          maxPages: 100,
        },
      });

      expect(instruction.validateSync()).toBeUndefined();
      expect(instruction.toObject().payload).toMatchObject({
        runId: 'run-1',
        scope: { kind: 'subtree', pagePath: '/a' },
        maxPages: 100,
      });
    });

    it('keeps maxPages null for a system run', () => {
      const instruction = new VaultInstruction({
        op: 'reconcile',
        payload: { runId: 'run-2', scope: { kind: 'all' }, maxPages: null },
      });

      expect(instruction.validateSync()).toBeUndefined();
      expect(instruction.toObject().payload.maxPages).toBeNull();
      expect(instruction.toObject().payload.scope).toEqual({ kind: 'all' });
    });

    it('accepts rebuild with a runId', () => {
      const instruction = new VaultInstruction({
        op: 'rebuild',
        payload: { runId: 'run-3' },
      });

      expect(instruction.validateSync()).toBeUndefined();
      expect(instruction.toObject().payload.runId).toBe('run-3');
    });

    it('rejects a scope of an unknown kind', () => {
      const instruction = new VaultInstruction({
        op: 'reconcile',
        payload: { runId: 'run-4', scope: { kind: 'nope' }, maxPages: null },
      });

      expect(instruction.validateSync()).toBeDefined();
    });

    it('rejects an unknown op', () => {
      const instruction = new VaultInstruction({
        op: 'no-such-op',
        payload: {},
      });

      expect(instruction.validateSync()).toBeDefined();
    });
  });

  describe('legacy ops', () => {
    it.each([
      'upsert',
      'bulk-upsert',
      'remove',
      'rename-prefix',
      'reset-all',
    ] as const)('still accepts %s', (op) => {
      const instruction = new VaultInstruction({ op, payload: {} });

      expect(instruction.validateSync()).toBeUndefined();
    });

    it('still stores a legacy payload', () => {
      const instruction = new VaultInstruction({
        op: 'bulk-upsert',
        payload: {
          namespace: 'public',
          entries: [{ pageId: 'p', pagePath: '/p', revisionId: 'r' }],
        },
      });

      expect(instruction.toObject().payload).toMatchObject({
        namespace: 'public',
        entries: [{ pageId: 'p', pagePath: '/p', revisionId: 'r' }],
      });
    });
  });
});
