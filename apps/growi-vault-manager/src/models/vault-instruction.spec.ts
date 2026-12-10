import { describe, expect, it } from 'vitest';

import { VaultInstructionModel } from './vault-instruction.js';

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
