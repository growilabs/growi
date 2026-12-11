import { PageGrant } from '@growi/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { Admission, RenameGate } from '../../rename-gate';
import type { PageGrantState } from '../../vault-namespace-mapper';
import { createDriftDetector } from '../drift-detector';

// ---------------------------------------------------------------------------
// Mock factories
// ---------------------------------------------------------------------------

const mockVaultSyncStateFindOne = vi.fn();
const mockVaultSyncStateUpdateOne = vi.fn();

const mockVaultSyncState = {
  findOne: mockVaultSyncStateFindOne,
  updateOne: mockVaultSyncStateUpdateOne,
} as unknown as Parameters<typeof createDriftDetector>[0]['vaultSyncState'];

const mockVaultInstructionCreate = vi.fn();

const mockVaultInstruction = {
  create: mockVaultInstructionCreate,
} as unknown as Parameters<typeof createDriftDetector>[0]['vaultInstruction'];

const mockPageFind = vi.fn();
const mockPageModel = {
  find: mockPageFind,
} as unknown as Parameters<typeof createDriftDetector>[0]['pageModel'];

const mockComputePageNamespaces = vi.fn();
const mockNamespaceMapper = {
  computePageNamespaces: mockComputePageNamespaces,
};

const mockCreateActivity = vi.fn();

/** The grant the gate reads with the path; these callers do not use it. */
const grantState: PageGrantState = {
  grant: PageGrant.GRANT_PUBLIC,
  grantedGroups: [],
  grantedUsers: [],
};

const mockRenameGate = mock<RenameGate>();

/** Admits every page at the path it was read with, except the given overrides. */
function admitAllExcept(overrides: Record<string, Admission> = {}) {
  mockRenameGate.admitMany.mockImplementation((pages) =>
    Promise.resolve(
      new Map(
        pages.map(({ id, path }): [string, Admission] => [
          id,
          overrides[id] ?? { kind: 'write', pagePath: path, grantState },
        ]),
      ),
    ),
  );
}

// ---------------------------------------------------------------------------
// Default config
// ---------------------------------------------------------------------------

const MAX_PAGES_PER_TICK = 10_000;
const INTERVAL_MS = 300_000;

// ---------------------------------------------------------------------------
// Helper: build a minimal page object
// ---------------------------------------------------------------------------

function makePage(
  overrides: Partial<{
    _id: string;
    path: string;
    updatedAt: Date;
    revision: string | null;
  }> = {},
) {
  return {
    _id: overrides._id ?? 'page-id-1',
    path: overrides.path ?? '/foo',
    updatedAt: overrides.updatedAt ?? new Date('2024-01-01T00:00:00Z'),
    revision:
      overrides.revision === undefined ? 'revision-id-1' : overrides.revision,
  };
}

// ---------------------------------------------------------------------------
// Helper: build a lean cursor-like array with `.lean()` support
// ---------------------------------------------------------------------------

function makePageCursor(pages: ReturnType<typeof makePage>[]) {
  const cursor = {
    limit: (_n: number) => cursor,
    lean: () => Promise.resolve(pages),
  };
  return cursor;
}

// ---------------------------------------------------------------------------
// Helper: build a VaultSyncState document
// ---------------------------------------------------------------------------

function makeSyncState(overrides: Record<string, unknown> = {}) {
  return {
    bootstrapState: 'done',
    bootstrapCompletedAt: new Date('2024-01-01T00:00:00Z'),
    driftLastWatermark: null,
    driftLastSweepAt: null,
    driftDetectedSinceBoot: 0,
    driftRepairsEmittedSinceBoot: 0,
    driftLastError: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Factory helper
// ---------------------------------------------------------------------------

function createDetector(
  opts: {
    maxPagesPerTick?: number;
    intervalMs?: number;
    createActivity?: (data: unknown) => Promise<unknown>;
  } = {},
) {
  return createDriftDetector({
    vaultSyncState: mockVaultSyncState,
    vaultInstruction: mockVaultInstruction,
    pageModel: mockPageModel,
    namespaceMapper: mockNamespaceMapper,
    renameGate: mockRenameGate,
    maxPagesPerTick: opts.maxPagesPerTick ?? MAX_PAGES_PER_TICK,
    intervalMs: opts.intervalMs ?? INTERVAL_MS,
    createActivity: opts.createActivity ?? mockCreateActivity,
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('DriftDetector', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mockVaultSyncStateUpdateOne.mockResolvedValue({});
    mockVaultInstructionCreate.mockResolvedValue({});
    mockCreateActivity.mockResolvedValue(undefined);
    admitAllExcept();
    mockRenameGate.takeOverStuckChanges.mockResolvedValue({
      pageIds: [],
      renameIds: [],
    });
    mockRenameGate.releaseTakenOver.mockResolvedValue();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const writtenEntries = (): { pageId: string; pagePath: string }[] =>
    mockVaultInstructionCreate.mock.calls.flatMap(
      ([doc]) => doc.payload.entries,
    );

  const writtenPageIds = (): string[] =>
    writtenEntries().map((entry) => entry.pageId);

  const watermarkUpdates = () =>
    mockVaultSyncStateUpdateOne.mock.calls.filter(
      ([, update]) => update.$set?.driftLastWatermark !== undefined,
    );

  const recordedError = (): string | undefined =>
    mockVaultSyncStateUpdateOne.mock.calls.find(
      ([, update]) => update.$set?.driftLastError != null,
    )?.[1].$set.driftLastError;

  // -------------------------------------------------------------------------
  // (a) done state + changed pages → bulk-upsert instructions emitted
  // -------------------------------------------------------------------------
  describe('(a) done state + changed pages → bulk-upsert instructions emitted', () => {
    it('emits bulk-upsert instruction per namespace per page', async () => {
      const watermark = new Date('2024-01-01T00:00:00Z');
      const page1 = makePage({
        _id: 'p1',
        path: '/foo',
        updatedAt: new Date('2024-01-02T00:00:00Z'),
      });
      const page2 = makePage({
        _id: 'p2',
        path: '/bar',
        updatedAt: new Date('2024-01-03T00:00:00Z'),
      });

      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () =>
          Promise.resolve(makeSyncState({ driftLastWatermark: watermark })),
      });
      mockPageFind.mockReturnValue(makePageCursor([page1, page2]));
      admitAllExcept({
        p2: {
          kind: 'write',
          pagePath: page2.path,
          grantState: { ...grantState, grant: PageGrant.GRANT_USER_GROUP },
        },
      });
      mockComputePageNamespaces.mockImplementation((page: PageGrantState) => ({
        current:
          page.grant === PageGrant.GRANT_USER_GROUP
            ? ['public', 'group-abc']
            : ['public'],
      }));

      const detector = createDetector();
      await detector['_tick']();

      // page1 → 1 namespace → 1 instruction
      // page2 → 2 namespaces → 2 instructions
      expect(mockVaultInstructionCreate).toHaveBeenCalledTimes(3);

      // All instructions must use op=bulk-upsert and carry the page's actual
      // revisionId — the VaultInstruction schema marks revisionId required,
      // so an empty sentinel would fail to persist in production.
      for (const [doc] of mockVaultInstructionCreate.mock.calls) {
        expect(doc.op).toBe('bulk-upsert');
        expect(doc.payload.entries[0].revisionId).toBe('revision-id-1');
      }

      // Watermark updated to max(updatedAt) = page2.updatedAt
      const [, update] = mockVaultSyncStateUpdateOne.mock.calls[0];
      expect(update.$set.driftLastWatermark).toEqual(page2.updatedAt);
      expect(update.$set.driftLastError).toBeNull();
    });

    it('skips pages without a revision instead of emitting an instruction with an empty revisionId', async () => {
      const pageWithoutRevision = makePage({
        _id: 'p-no-rev',
        path: '/intermediate',
        updatedAt: new Date('2024-01-02T00:00:00Z'),
        revision: null,
      });

      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () => Promise.resolve(makeSyncState()),
      });
      mockPageFind.mockReturnValue(makePageCursor([pageWithoutRevision]));
      mockComputePageNamespaces.mockReturnValue({ current: ['public'] });

      const detector = createDetector();
      await detector['_tick']();

      // No instruction is emitted for a page without a revision.
      expect(mockVaultInstructionCreate).not.toHaveBeenCalled();

      // The watermark still advances past this page so it is not retried forever.
      const [, update] = mockVaultSyncStateUpdateOne.mock.calls[0];
      expect(update.$set.driftLastWatermark).toEqual(
        pageWithoutRevision.updatedAt,
      );
      expect(update.$set.driftLastError).toBeNull();
    });

    it('updates driftDetectedSinceBoot and driftRepairsEmittedSinceBoot', async () => {
      const page1 = makePage({
        _id: 'p1',
        path: '/foo',
        updatedAt: new Date('2024-01-02T00:00:00Z'),
      });

      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () =>
          Promise.resolve(
            makeSyncState({
              driftDetectedSinceBoot: 5,
              driftRepairsEmittedSinceBoot: 3,
            }),
          ),
      });
      mockPageFind.mockReturnValue(makePageCursor([page1]));
      mockComputePageNamespaces.mockReturnValue({ current: ['public'] });

      const detector = createDetector();
      await detector['_tick']();

      const [, update] = mockVaultSyncStateUpdateOne.mock.calls[0];
      expect(update.$set.driftDetectedSinceBoot).toBe(6); // 5 + 1
      expect(update.$set.driftRepairsEmittedSinceBoot).toBe(4); // 3 + 1
    });

    it('does not count a page whose grant gives no namespace', async () => {
      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () =>
          Promise.resolve(
            makeSyncState({
              driftDetectedSinceBoot: 5,
              driftRepairsEmittedSinceBoot: 3,
            }),
          ),
      });
      mockPageFind.mockReturnValue(makePageCursor([makePage({ _id: 'p1' })]));
      mockComputePageNamespaces.mockReturnValue({ current: [] });

      await createDetector()._tick();

      const [, update] = mockVaultSyncStateUpdateOne.mock.calls[0];
      expect(update.$set.driftDetectedSinceBoot).toBe(5);
      expect(update.$set.driftRepairsEmittedSinceBoot).toBe(3);
    });
  });

  // -------------------------------------------------------------------------
  // (b) trashed page change → bulk-upsert issued for grant-derived namespace
  // -------------------------------------------------------------------------
  describe('(b) trashed page → bulk-upsert issued (no trash filter)', () => {
    it('does NOT skip /trash/ pages — emits bulk-upsert for their namespace', async () => {
      const trashedPage = makePage({
        _id: 'p-trash',
        path: '/trash/foo',
        updatedAt: new Date('2024-01-02T00:00:00Z'),
      });

      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () => Promise.resolve(makeSyncState()),
      });
      mockPageFind.mockReturnValue(makePageCursor([trashedPage]));
      mockComputePageNamespaces.mockReturnValue({ current: ['public'] });

      const detector = createDetector();
      await detector['_tick']();

      // Must emit bulk-upsert even for trash page
      expect(mockVaultInstructionCreate).toHaveBeenCalledTimes(1);
      const [doc] = mockVaultInstructionCreate.mock.calls[0];
      expect(doc.op).toBe('bulk-upsert');
      expect(doc.payload.entries[0].pagePath).toBe('/trash/foo');
    });
  });

  // -------------------------------------------------------------------------
  // (c) restore (/trash/foo → /foo) still emits bulk-upsert
  // -------------------------------------------------------------------------
  describe('(c) restored page (/trash/foo → /foo) → bulk-upsert emitted', () => {
    it('emits bulk-upsert for the restored page path', async () => {
      const restoredPage = makePage({
        _id: 'p-restored',
        path: '/foo',
        updatedAt: new Date('2024-01-02T00:00:00Z'),
      });

      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () => Promise.resolve(makeSyncState()),
      });
      mockPageFind.mockReturnValue(makePageCursor([restoredPage]));
      mockComputePageNamespaces.mockReturnValue({ current: ['public'] });

      const detector = createDetector();
      await detector['_tick']();

      expect(mockVaultInstructionCreate).toHaveBeenCalledTimes(1);
      const [doc] = mockVaultInstructionCreate.mock.calls[0];
      expect(doc.op).toBe('bulk-upsert');
      expect(doc.payload.entries[0].pagePath).toBe('/foo');
    });
  });

  // -------------------------------------------------------------------------
  // (d) bootstrapState !== 'done' → tick early return
  // -------------------------------------------------------------------------
  describe('(d) bootstrapState !== done → tick early return', () => {
    it.each([
      'pending',
      'running',
      'verifying',
      'failed',
      'retrying',
      'escalated',
    ] as const)('skips tick when state is %s', async (state) => {
      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () => Promise.resolve(makeSyncState({ bootstrapState: state })),
      });

      const detector = createDetector();
      await detector['_tick']();

      expect(mockVaultInstructionCreate).not.toHaveBeenCalled();
      expect(mockVaultSyncStateUpdateOne).not.toHaveBeenCalled();
    });

    it('also skips when vault_sync_state doc is null', async () => {
      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () => Promise.resolve(null),
      });

      const detector = createDetector();
      await detector['_tick']();

      expect(mockVaultInstructionCreate).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // (e) namespace mapper throws → watermark not updated
  // -------------------------------------------------------------------------
  describe('(e) namespaceMapper throws → watermark not updated', () => {
    it('does not update watermark when mapper throws', async () => {
      const page1 = makePage({
        _id: 'p1',
        path: '/foo',
        updatedAt: new Date('2024-01-02T00:00:00Z'),
      });

      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () => Promise.resolve(makeSyncState()),
      });
      mockPageFind.mockReturnValue(makePageCursor([page1]));
      mockComputePageNamespaces.mockImplementation(() => {
        throw new Error('mapper failure');
      });

      const detector = createDetector();
      await detector['_tick']();

      // updateOne for watermark must NOT have been called
      const watermarkUpdate = mockVaultSyncStateUpdateOne.mock.calls.find(
        ([, update]) => update.$set?.driftLastWatermark !== undefined,
      );
      expect(watermarkUpdate).toBeUndefined();
    });

    it('records error in driftLastError when mapper throws', async () => {
      const page1 = makePage({
        _id: 'p1',
        path: '/foo',
        updatedAt: new Date('2024-01-02T00:00:00Z'),
      });

      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () => Promise.resolve(makeSyncState()),
      });
      mockPageFind.mockReturnValue(makePageCursor([page1]));
      mockComputePageNamespaces.mockImplementation(() => {
        throw new Error('mapper failure');
      });

      const detector = createDetector();
      await detector['_tick']();

      // Some updateOne with driftLastError set must have been called
      const errorUpdate = mockVaultSyncStateUpdateOne.mock.calls.find(
        ([, update]) => update.$set?.driftLastError != null,
      );
      expect(errorUpdate).toBeDefined();
    });
  });

  // -------------------------------------------------------------------------
  // (f) v1 fixed: drift detector does NOT emit `remove`
  // -------------------------------------------------------------------------
  describe('(f) v1 scope: no remove instructions emitted', () => {
    it('never creates an instruction with op=remove', async () => {
      const page1 = makePage({
        _id: 'p1',
        path: '/foo',
        updatedAt: new Date('2024-01-02T00:00:00Z'),
      });

      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () => Promise.resolve(makeSyncState()),
      });
      mockPageFind.mockReturnValue(makePageCursor([page1]));
      mockComputePageNamespaces.mockReturnValue({ current: ['public'] });

      const detector = createDetector();
      await detector['_tick']();

      for (const [doc] of mockVaultInstructionCreate.mock.calls) {
        expect(doc.op).not.toBe('remove');
      }
    });
  });

  // -------------------------------------------------------------------------
  // (g) scope-out: maxPagesPerTick exceeded
  // -------------------------------------------------------------------------
  describe('(g) scope-out: maxPagesPerTick exceeded', () => {
    it('emits 0 instructions, does not update watermark, sets driftLastError, emits out-of-scope audit event', async () => {
      const maxPages = 5;
      // Return maxPages+1 pages to trigger scope-out
      const pages = Array.from({ length: maxPages + 1 }, (_, i) =>
        makePage({
          _id: `p${i}`,
          path: `/page-${i}`,
          updatedAt: new Date(2024, 0, i + 1),
        }),
      );

      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () => Promise.resolve(makeSyncState()),
      });
      mockPageFind.mockReturnValue(makePageCursor(pages));

      const detector = createDetector({ maxPagesPerTick: maxPages });
      await detector['_tick']();

      // 0 instructions
      expect(mockVaultInstructionCreate).not.toHaveBeenCalled();

      // Watermark must NOT be updated
      const watermarkUpdate = mockVaultSyncStateUpdateOne.mock.calls.find(
        ([, update]) => update.$set?.driftLastWatermark !== undefined,
      );
      expect(watermarkUpdate).toBeUndefined();

      // driftLastError must be set (2-choice message)
      const errorUpdate = mockVaultSyncStateUpdateOne.mock.calls.find(
        ([, update]) => update.$set?.driftLastError != null,
      );
      expect(errorUpdate).toBeDefined();
      const errorMsg: string = errorUpdate![1].$set.driftLastError;
      // 2-choice message: must mention both resolution options
      expect(errorMsg).toContain('vaultDriftMaxPagesPerTick');
      expect(errorMsg).toContain('VAULT_BOOTSTRAP_ON_START=force');

      // drift-sweep-out-of-scope audit event must be emitted
      const outOfScopeCall = mockCreateActivity.mock.calls.find(
        ([params]) =>
          params?.action === 'vault.resilience.drift-sweep-out-of-scope',
      );
      expect(outOfScopeCall).toBeDefined();
    });
  });

  // -------------------------------------------------------------------------
  // Watermark logic: use bootstrapCompletedAt when driftLastWatermark is null
  // -------------------------------------------------------------------------
  // -------------------------------------------------------------------------
  // (h) rename gate: repairs go through the gate before being written
  // -------------------------------------------------------------------------
  describe('(h) rename gate', () => {
    const heldPage = makePage({
      _id: 'p-held',
      path: '/from/child',
      updatedAt: new Date('2024-01-03T00:00:00Z'),
    });
    const freePage = makePage({
      _id: 'p-free',
      path: '/other',
      updatedAt: new Date('2024-01-02T00:00:00Z'),
    });

    beforeEach(() => {
      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () => Promise.resolve(makeSyncState()),
      });
      mockComputePageNamespaces.mockReturnValue({ current: ['public'] });
    });

    it('does not write a page the gate holds, writes the others, and advances the watermark past it', async () => {
      mockPageFind.mockReturnValue(makePageCursor([heldPage, freePage]));
      admitAllExcept({
        'p-held': {
          kind: 'held',
          pagePath: heldPage.path,
          grantState,
          renames: [{ fromPath: '/from', toPath: '/to' }],
        },
      });

      await createDetector()._tick();

      expect(writtenPageIds()).toEqual(['p-free']);
      const [[, update]] = watermarkUpdates();
      expect(update.$set.driftLastWatermark).toEqual(heldPage.updatedAt);
      expect(update.$set.driftLastError).toBeNull();
    });

    it('writes at the path the gate returns, not the path read by the sweep', async () => {
      mockPageFind.mockReturnValue(makePageCursor([freePage]));
      admitAllExcept({
        'p-free': { kind: 'write', pagePath: '/moved/other', grantState },
      });

      await createDetector()._tick();

      expect(writtenEntries().map((entry) => entry.pagePath)).toEqual([
        '/moved/other',
      ]);
    });

    it('writes into the namespaces of the grant the gate read, not the grant read by the sweep', async () => {
      const onlyMe: PageGrantState = {
        grant: PageGrant.GRANT_OWNER,
        grantedGroups: [],
        grantedUsers: ['u1'],
      };
      mockComputePageNamespaces.mockImplementation((page: PageGrantState) => ({
        current:
          page.grant === PageGrant.GRANT_OWNER
            ? ['user-u1-only-me']
            : ['public'],
      }));
      const sweptAsPublic = { ...freePage, grant: PageGrant.GRANT_PUBLIC };
      mockPageFind.mockReturnValue(makePageCursor([sweptAsPublic]));
      admitAllExcept({
        'p-free': {
          kind: 'write',
          pagePath: freePage.path,
          grantState: onlyMe,
        },
      });

      await createDetector()._tick();

      expect(
        mockVaultInstructionCreate.mock.calls.map(
          ([doc]) => doc.payload.namespace,
        ),
      ).toEqual(['user-u1-only-me']);
    });

    it('fails the tick without writing or advancing the watermark when the gate fails', async () => {
      mockPageFind.mockReturnValue(makePageCursor([heldPage, freePage]));
      mockRenameGate.admitMany.mockRejectedValue(new Error('gate failure'));

      await createDetector()._tick();

      expect(mockVaultInstructionCreate).not.toHaveBeenCalled();
      expect(watermarkUpdates()).toEqual([]);
      expect(recordedError()).toContain('gate failure');
      expect(mockCreateActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'vault.resilience.drift-sweep-failed',
        }),
      );
    });

    describe('(h2) deciding right before each write', () => {
      // More pages than one decision covers, so the sweep writes some before
      // it decides on the last one.
      const freePages = Array.from({ length: 150 }, (_, i) =>
        makePage({ _id: `p-${i}`, path: `/free/${i}` }),
      );
      const latePage = makePage({ _id: 'p-late', path: '/from/child' });

      it('holds a page whose rename starts after the sweep began writing', async () => {
        mockPageFind.mockReturnValue(makePageCursor([...freePages, latePage]));
        let renameRunning = false;
        mockVaultInstructionCreate.mockImplementation(() => {
          renameRunning = true;
          return Promise.resolve({});
        });
        mockRenameGate.admitMany.mockImplementation((pages) =>
          Promise.resolve(
            new Map(
              pages.map(({ id, path }): [string, Admission] => [
                id,
                renameRunning && path.startsWith('/from/')
                  ? {
                      kind: 'held',
                      pagePath: path,
                      grantState,
                      renames: [{ fromPath: '/from', toPath: '/to' }],
                    }
                  : { kind: 'write', pagePath: path, grantState },
              ]),
            ),
          ),
        );

        await createDetector()._tick();

        const writtenPaths = writtenEntries().map((entry) => entry.pagePath);
        expect(writtenPaths).toHaveLength(freePages.length);
        expect(writtenPaths).not.toContain(latePage.path);
      });

      it('fails the tick without advancing the watermark or releasing when a later decision fails', async () => {
        mockPageFind.mockImplementation((query: { _id?: unknown }) =>
          makePageCursor(query._id == null ? [...freePages, latePage] : []),
        );
        mockRenameGate.takeOverStuckChanges.mockResolvedValue({
          pageIds: ['p-0'],
          renameIds: ['stopped-rename'],
        });
        let written = false;
        mockVaultInstructionCreate.mockImplementation(() => {
          written = true;
          return Promise.resolve({});
        });
        mockRenameGate.admitMany.mockImplementation((pages) =>
          written
            ? Promise.reject(new Error('gate failure'))
            : Promise.resolve(
                new Map(
                  pages.map(({ id, path }): [string, Admission] => [
                    id,
                    { kind: 'write', pagePath: path, grantState },
                  ]),
                ),
              ),
        );

        await createDetector()._tick();

        expect(watermarkUpdates()).toEqual([]);
        expect(recordedError()).toContain('gate failure');
        expect(mockRenameGate.releaseTakenOver).not.toHaveBeenCalled();
      });
    });
  });

  // -------------------------------------------------------------------------
  // (i) pages held by stopped renames are taken over and written
  // -------------------------------------------------------------------------
  describe('(i) pages held by stopped renames', () => {
    const watermarkPage = makePage({
      _id: 'p-recent',
      path: '/recent',
      updatedAt: new Date('2024-01-02T00:00:00Z'),
    });
    // A grant-only change leaves updatedAt alone, so the watermark never
    // selects this page; here it is even newer than the selected one, to show
    // it does not move the watermark either.
    const stuckPage = makePage({
      _id: 'p-stuck',
      path: '/to/child',
      updatedAt: new Date('2024-01-05T00:00:00Z'),
    });

    const STOPPED_RENAME_ID = 'stopped-rename';

    function takeOver(...pageIds: string[]) {
      mockRenameGate.takeOverStuckChanges.mockResolvedValue({
        pageIds,
        renameIds: [STOPPED_RENAME_ID],
      });
    }

    /** Serves the watermark query and the by-id load of taken-over pages. */
    function servePages(
      selected: ReturnType<typeof makePage>[],
      byId: ReturnType<typeof makePage>[],
    ) {
      mockPageFind.mockImplementation((query: { _id?: { $in: string[] } }) =>
        makePageCursor(
          query._id == null
            ? selected
            : byId.filter((page) => query._id?.$in.includes(page._id)),
        ),
      );
    }

    beforeEach(() => {
      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () =>
          Promise.resolve(
            makeSyncState({
              driftLastWatermark: new Date('2024-01-01T00:00:00Z'),
            }),
          ),
      });
      mockComputePageNamespaces.mockReturnValue({ current: ['public'] });
    });

    it('writes a taken-over page the watermark did not select, then releases it', async () => {
      takeOver('p-stuck');
      servePages([watermarkPage], [stuckPage]);

      await createDetector()._tick();

      expect(writtenPageIds().sort()).toEqual(['p-recent', 'p-stuck']);
      expect(mockRenameGate.releaseTakenOver).toHaveBeenCalledWith({
        pageIds: ['p-stuck'],
        renameIds: [STOPPED_RENAME_ID],
      });
      const [[, update]] = watermarkUpdates();
      expect(update.$set.driftLastWatermark).toEqual(watermarkPage.updatedAt);
    });

    it('writes a page both selected and taken over only once', async () => {
      takeOver('p-recent');
      servePages([watermarkPage], [watermarkPage]);

      await createDetector()._tick();

      expect(writtenPageIds()).toEqual(['p-recent']);
      expect(mockRenameGate.releaseTakenOver).toHaveBeenCalledWith({
        pageIds: ['p-recent'],
        renameIds: [STOPPED_RENAME_ID],
      });
    });

    it('leaves the watermark unset when only taken-over pages were written', async () => {
      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () => Promise.resolve(makeSyncState()),
      });
      takeOver('p-stuck');
      servePages([], [stuckPage]);

      await createDetector()._tick();

      expect(writtenPageIds()).toEqual(['p-stuck']);
      const [[, update]] = mockVaultSyncStateUpdateOne.mock.calls;
      expect(update.$set.driftLastWatermark).toBeNull();
      expect(update.$set.driftLastError).toBeNull();
    });

    it('releases taken-over pages that have nothing to write: gone, held by a running rename, or without a revision', async () => {
      takeOver('p-deleted', 'p-gone', 'p-held', 'p-no-rev');
      servePages(
        [],
        [
          makePage({ _id: 'p-gone' }),
          makePage({ _id: 'p-held', path: '/from/child' }),
          makePage({ _id: 'p-no-rev', revision: null }),
        ],
      );
      admitAllExcept({
        'p-gone': { kind: 'gone' },
        'p-held': {
          kind: 'held',
          pagePath: '/from/child',
          grantState,
          renames: [{ fromPath: '/from', toPath: '/to' }],
        },
      });

      await createDetector()._tick();

      expect(mockVaultInstructionCreate).not.toHaveBeenCalled();
      const [[released]] = mockRenameGate.releaseTakenOver.mock.calls;
      expect(released.renameIds).toEqual([STOPPED_RENAME_ID]);
      expect([...released.pageIds].sort()).toEqual([
        'p-deleted',
        'p-gone',
        'p-held',
        'p-no-rev',
      ]);
    });

    it('fails the tick and keeps a taken-over page recorded when writing it fails', async () => {
      takeOver('p-stuck');
      servePages([watermarkPage], [stuckPage]);
      mockVaultInstructionCreate.mockRejectedValue(new Error('write failure'));

      await createDetector()._tick();

      expect(mockRenameGate.releaseTakenOver).not.toHaveBeenCalled();
      expect(watermarkUpdates()).toEqual([]);
      expect(recordedError()).toContain('write failure');
      expect(mockCreateActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'vault.resilience.drift-sweep-failed',
        }),
      );
    });

    it('fails the tick without writing or advancing the watermark when the take-over read fails', async () => {
      mockRenameGate.takeOverStuckChanges.mockRejectedValue(
        new Error('read failure'),
      );
      servePages([watermarkPage], []);

      await createDetector()._tick();

      expect(mockVaultInstructionCreate).not.toHaveBeenCalled();
      expect(watermarkUpdates()).toEqual([]);
      expect(recordedError()).toContain('read failure');
      expect(mockCreateActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'vault.resilience.drift-sweep-failed',
        }),
      );
    });

    it('keeps the tick successful when releasing fails', async () => {
      takeOver('p-stuck');
      servePages([watermarkPage], [stuckPage]);
      mockRenameGate.releaseTakenOver.mockRejectedValue(
        new Error('release failure'),
      );

      await createDetector()._tick();

      const [[, update]] = watermarkUpdates();
      expect(update.$set.driftLastWatermark).toEqual(watermarkPage.updatedAt);
      expect(update.$set.driftLastError).toBeNull();
    });
  });

  describe('watermark fallback', () => {
    it('uses bootstrapCompletedAt when driftLastWatermark is null', async () => {
      const completedAt = new Date('2024-01-01T12:00:00Z');

      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () =>
          Promise.resolve(
            makeSyncState({
              driftLastWatermark: null,
              bootstrapCompletedAt: completedAt,
            }),
          ),
      });
      mockPageFind.mockReturnValue(makePageCursor([]));

      const detector = createDetector();
      await detector['_tick']();

      // find() should have been called with updatedAt > completedAt
      const [filter] = mockPageFind.mock.calls[0];
      expect(filter.updatedAt.$gt).toEqual(completedAt);
    });

    it('uses epoch 0 when both driftLastWatermark and bootstrapCompletedAt are null', async () => {
      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () =>
          Promise.resolve(
            makeSyncState({
              driftLastWatermark: null,
              bootstrapCompletedAt: null,
            }),
          ),
      });
      mockPageFind.mockReturnValue(makePageCursor([]));

      const detector = createDetector();
      await detector['_tick']();

      const [filter] = mockPageFind.mock.calls[0];
      expect(filter.updatedAt.$gt).toEqual(new Date(0));
    });
  });

  // -------------------------------------------------------------------------
  // start() / stop() interval management
  // -------------------------------------------------------------------------
  describe('start() / stop()', () => {
    it('calls _tick() on each interval', async () => {
      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () =>
          Promise.resolve(makeSyncState({ bootstrapState: 'running' })),
      });

      const detector = createDetector({ intervalMs: 1000 });
      detector.start();

      await vi.advanceTimersByTimeAsync(1000);
      expect(mockVaultSyncStateFindOne).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1000);
      expect(mockVaultSyncStateFindOne).toHaveBeenCalledTimes(2);

      await detector.stop();
    });

    it('stop() prevents further ticks', async () => {
      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () =>
          Promise.resolve(makeSyncState({ bootstrapState: 'running' })),
      });

      const detector = createDetector({ intervalMs: 1000 });
      detector.start();
      await detector.stop();

      await vi.advanceTimersByTimeAsync(5000);
      expect(mockVaultSyncStateFindOne).not.toHaveBeenCalled();
    });

    it('calling start() twice does not double-tick', async () => {
      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () =>
          Promise.resolve(makeSyncState({ bootstrapState: 'running' })),
      });

      const detector = createDetector({ intervalMs: 1000 });
      detector.start();
      detector.start(); // second call should be a no-op or replace the old interval

      await vi.advanceTimersByTimeAsync(1000);
      // Should be called only once per interval, not twice
      expect(mockVaultSyncStateFindOne).toHaveBeenCalledTimes(1);

      await detector.stop();
    });

    /** Holds every state read until the returned release is called. */
    function holdStateReads(): () => void {
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () =>
          held.then(() => makeSyncState({ bootstrapState: 'running' })),
      });
      return release;
    }

    it('does not start a tick while the previous one is still running', async () => {
      const release = holdStateReads();
      const detector = createDetector({ intervalMs: 1000 });
      detector.start();

      await vi.advanceTimersByTimeAsync(3000);
      expect(mockVaultSyncStateFindOne).toHaveBeenCalledTimes(1);

      release();
      await vi.advanceTimersByTimeAsync(1000);
      expect(mockVaultSyncStateFindOne).toHaveBeenCalledTimes(2);

      await detector.stop();
    });

    it('keeps ticking after a tick fails', async () => {
      mockVaultSyncStateFindOne.mockReturnValueOnce({
        lean: () => Promise.reject(new Error('state read failure')),
      });
      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () =>
          Promise.resolve(makeSyncState({ bootstrapState: 'running' })),
      });
      const detector = createDetector({ intervalMs: 1000 });
      detector.start();

      await vi.advanceTimersByTimeAsync(2000);
      expect(mockCreateActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'vault.resilience.drift-sweep-failed',
          details: { error: 'state read failure' },
        }),
      );
      expect(mockVaultSyncStateFindOne).toHaveBeenCalledTimes(2);

      await detector.stop();
    });

    it('stop() resolves only after the running tick has finished', async () => {
      const release = holdStateReads();
      const detector = createDetector({ intervalMs: 1000 });
      detector.start();
      await vi.advanceTimersByTimeAsync(1000);

      let stopped = false;
      const stopping = detector.stop().then(() => {
        stopped = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(stopped).toBe(false);

      release();
      await stopping;
      await vi.advanceTimersByTimeAsync(5000);
      expect(mockVaultSyncStateFindOne).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------------------------------------------------------------
  // driftLastSweepAt updated on successful tick
  // -------------------------------------------------------------------------
  describe('driftLastSweepAt', () => {
    it('is set to current date on successful empty tick', async () => {
      mockVaultSyncStateFindOne.mockReturnValue({
        lean: () => Promise.resolve(makeSyncState()),
      });
      mockPageFind.mockReturnValue(makePageCursor([]));

      const now = new Date('2025-05-20T10:00:00Z');
      vi.setSystemTime(now);

      const detector = createDetector();
      await detector['_tick']();

      const [, update] = mockVaultSyncStateUpdateOne.mock.calls[0];
      expect(update.$set.driftLastSweepAt).toEqual(now);
    });
  });
});
