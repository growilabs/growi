import { VAULT_PLACEMENT_BATCH_SIZE } from '@growi/core/dist/interfaces/vault';
import { describe, expect, it } from 'vitest';

import {
  toStoredInstruction,
  VaultInstructionModel,
} from './vault-instruction.js';

// Schema validation and casting only; no MongoDB connection is needed.
// toMatchObject: the legacy `entries` array default is added to every payload.

function build(op: string, payload: Record<string, unknown>) {
  return new VaultInstructionModel({ op, payload, issuedAt: new Date() });
}

describe('VaultInstructionModel schema', () => {
  it('accepts a place-pages instruction and keeps its page ids', () => {
    const doc = build('place-pages', { pageIds: ['p1', 'p2'] });

    expect(doc.validateSync()).toBeUndefined();
    expect(doc.toObject().payload).toMatchObject({ pageIds: ['p1', 'p2'] });
  });

  it.each([
    { kind: 'all' },
    { kind: 'subtree', pagePath: '/team' },
    { kind: 'page', pagePath: '/team/doc' },
  ])('accepts a reconcile instruction with scope $kind', (scope) => {
    const doc = build('reconcile', { runId: 'run-1', scope, maxPages: 100 });

    expect(doc.validateSync()).toBeUndefined();
    expect(doc.toObject().payload).toMatchObject({
      runId: 'run-1',
      scope,
      maxPages: 100,
    });
  });

  it('keeps a null maxPages of a system reconcile', () => {
    const doc = build('reconcile', {
      runId: 'run-1',
      scope: { kind: 'all' },
      maxPages: null,
    });

    expect(doc.validateSync()).toBeUndefined();
    expect(doc.toObject().payload).toMatchObject({
      runId: 'run-1',
      scope: { kind: 'all' },
      maxPages: null,
    });
  });

  it('accepts a rebuild instruction', () => {
    const doc = build('rebuild', { runId: 'run-2' });

    expect(doc.validateSync()).toBeUndefined();
    expect(doc.toObject().payload).toMatchObject({ runId: 'run-2' });
  });

  it('rejects a reconcile scope of an unknown kind', () => {
    const doc = build('reconcile', {
      runId: 'run-1',
      scope: { kind: 'everything' },
      maxPages: null,
    });

    expect(doc.validateSync()?.errors).toHaveProperty(['payload.scope.kind']);
  });

  it('still accepts a legacy instruction without adding the new payload fields', () => {
    const doc = build('upsert', {
      namespace: 'public',
      pageId: 'p1',
      pagePath: '/a',
      revisionId: 'r1',
    });

    expect(doc.validateSync()).toBeUndefined();
    const { payload } = doc.toObject();
    expect(payload).toMatchObject({
      namespace: 'public',
      pageId: 'p1',
      pagePath: '/a',
      revisionId: 'r1',
    });
    expect(payload).not.toHaveProperty('pageIds');
    expect(payload).not.toHaveProperty('scope');
    expect(payload).not.toHaveProperty('maxPages');
  });

  it('rejects an unknown op', () => {
    const doc = build('move-everything', {});

    expect(doc.validateSync()?.errors).toHaveProperty('op');
  });
});

describe('toStoredInstruction', () => {
  /** Reads a document as the processor does: the op and payload Mongoose cast. */
  function read(op: string, payload: Record<string, unknown>) {
    const doc = build(op, payload);
    return toStoredInstruction(doc.op, doc.payload);
  }

  it('returns a place-pages instruction with its page ids as a plain array', () => {
    const stored = read('place-pages', { pageIds: ['p1', 'p2'] });

    expect(stored).toEqual({
      op: 'place-pages',
      payload: { pageIds: ['p1', 'p2'] },
    });
    const pageIds =
      stored?.op === 'place-pages' ? stored.payload.pageIds : undefined;
    expect(Object.getPrototypeOf(pageIds)).toBe(Array.prototype);
  });

  it('returns a place-pages instruction of exactly the batch size', () => {
    const pageIds = Array.from(
      { length: VAULT_PLACEMENT_BATCH_SIZE },
      (_, i) => `p${i}`,
    );

    expect(read('place-pages', { pageIds })).toEqual({
      op: 'place-pages',
      payload: { pageIds },
    });
  });

  const scopes = [
    { kind: 'all' },
    { kind: 'subtree', pagePath: '/team' },
    { kind: 'page', pagePath: '/team/doc' },
  ] as const;
  const maxPagesCases = [
    { stored: { maxPages: null }, expected: null },
    { stored: {}, expected: null },
    { stored: { maxPages: 100 }, expected: 100 },
  ];

  describe.each(scopes)('a reconcile with scope $kind', (scope) => {
    it.each(
      maxPagesCases,
    )('is returned with maxPages $expected when stored as $stored', ({
      stored,
      expected,
    }) => {
      expect(read('reconcile', { runId: 'run-1', scope, ...stored })).toEqual({
        op: 'reconcile',
        payload: { runId: 'run-1', scope, maxPages: expected },
      });
    });
  });

  it('returns a rebuild instruction', () => {
    expect(read('rebuild', { runId: 'run-2' })).toEqual({
      op: 'rebuild',
      payload: { runId: 'run-2' },
    });
  });

  it.each([
    [
      'a subtree path not starting with /',
      'reconcile',
      {
        runId: 'r',
        scope: { kind: 'subtree', pagePath: 'team' },
        maxPages: null,
      },
    ],
    [
      'a page path not starting with /',
      'reconcile',
      { runId: 'r', scope: { kind: 'page', pagePath: 'doc' }, maxPages: null },
    ],
    [
      'a subtree without a path',
      'reconcile',
      { runId: 'r', scope: { kind: 'subtree' }, maxPages: null },
    ],
    [
      'a reconcile without a runId',
      'reconcile',
      { scope: { kind: 'all' }, maxPages: null },
    ],
    [
      'a reconcile without a scope',
      'reconcile',
      { runId: 'r', maxPages: null },
    ],
    [
      'a non-integer maxPages',
      'reconcile',
      { runId: 'r', scope: { kind: 'all' }, maxPages: 1.5 },
    ],
    ['a rebuild without a runId', 'rebuild', {}],
    ['a place-pages without page ids', 'place-pages', {}],
    [
      'a place-pages with more page ids than the batch size',
      'place-pages',
      {
        pageIds: Array.from(
          { length: VAULT_PLACEMENT_BATCH_SIZE + 1 },
          (_, i) => `p${i}`,
        ),
      },
    ],
  ])('returns undefined for %s', (_label, op, payload) => {
    expect(read(op, payload)).toBeUndefined();
  });

  it('returns a legacy payload as it is', () => {
    const doc = build('upsert', {
      namespace: 'public',
      pageId: 'p1',
      pagePath: '/a',
      revisionId: 'r1',
    });

    const stored = toStoredInstruction(doc.op, doc.payload);

    expect(stored?.op).toBe('upsert');
    expect(stored?.payload).toBe(doc.payload);
  });
});
