import { describe, expectTypeOf, it } from 'vitest';

import type {
  VaultInstruction,
  VaultReconcileScope,
} from './vault-instruction.js';

const accept = (_instruction: VaultInstruction): void => {};
const acceptScope = (_scope: VaultReconcileScope): void => {};

describe('VaultInstruction', () => {
  it('accepts a well-formed instruction of each op', () => {
    accept({ op: 'place-pages', payload: { pageIds: ['a'] } });
    accept({ op: 'rebuild', payload: { runId: 'r' } });
    accept({
      op: 'reconcile',
      payload: { runId: 'r', scope: { kind: 'all' }, maxPages: null },
    });
  });

  it('fails to compile when a required field is missing or an extra one is carried', () => {
    // @ts-expect-error pageIds is required
    accept({ op: 'place-pages', payload: {} });
    // @ts-expect-error placement instructions carry no path
    accept({ op: 'place-pages', payload: { pageIds: [], pagePath: '/x' } });
    // @ts-expect-error runId is required
    accept({ op: 'rebuild', payload: {} });
    // @ts-expect-error scope and maxPages are required
    accept({ op: 'reconcile', payload: { runId: 'r' } });
    // @ts-expect-error maxPages is required (null for system runs)
    accept({
      op: 'reconcile',
      payload: { runId: 'r', scope: { kind: 'all' } },
    });
    // @ts-expect-error the legacy ops are not part of VaultInstruction
    accept({ op: 'upsert', payload: {} });
    // @ts-expect-error subtree scope needs pagePath
    acceptScope({ kind: 'subtree' });
  });

  it('narrows the payload by op', () => {
    const narrow = (i: VaultInstruction) => {
      if (i.op === 'rebuild') {
        expectTypeOf(i.payload).toEqualTypeOf<{ readonly runId: string }>();
      }
    };
    expectTypeOf(narrow).toBeFunction();
  });
});
