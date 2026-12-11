import type { IPage } from '@growi/core';
import { PageGrant, PageStatus } from '@growi/core';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';
import { type MockProxy, mock } from 'vitest-mock-extended';

import type { Admission, RenameGate } from './rename-gate';
import type {
  CurrentPageState,
  ReadCurrentPageStates,
} from './vault-dispatcher';
import type {
  PageGrantState,
  VaultNamespaceMapper,
} from './vault-namespace-mapper';

// ---------------------------------------------------------------------------
// Mocks — declared before any module imports so that vi.mock() hoisting works.
// ---------------------------------------------------------------------------

// Mock the VaultInstruction model so tests do not require a real MongoDB connection.
vi.mock('~/features/growi-vault/server/models/vault-instruction', () => ({
  VaultInstruction: {
    create: vi.fn(),
  },
}));

// Mock logger to suppress output and allow assertion if needed.
vi.mock('~/utils/logger', () => ({
  default: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

// ---------------------------------------------------------------------------
// Lazy imports after mocks are hoisted
// ---------------------------------------------------------------------------

type VaultDispatcher = import('./vault-dispatcher').VaultDispatcher;

const getVaultInstruction = async () =>
  (await import('~/features/growi-vault/server/models/vault-instruction'))
    .VaultInstruction;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Page paths as stored in the DB, keyed by page id; buildPage records into it. */
const savedPaths = new Map<string, string>();

/** Page grants as stored in the DB, keyed by page id; buildPage records into it. */
const savedGrants = new Map<string, PageGrantState>();

/** Page revisions as stored in the DB, keyed by page id; buildPage records into it. */
const savedRevisions = new Map<string, string>();

/** Build a minimal IPage stub for test cases, saved in the DB at its path. */
const buildPage = (
  overrides: Partial<IPage & { _id: { toString(): string } }> = {},
): IPage & { _id: { toString(): string } } => {
  const page = {
    _id: { toString: () => 'page-id-001' },
    path: '/some/page',
    status: PageStatus.STATUS_PUBLISHED,
    grant: PageGrant.GRANT_PUBLIC,
    grantedGroups: [],
    creator: undefined,
    tags: [],
    seenUsers: [],
    grantedUsers: [],
    liker: [],
    parent: null,
    descendantCount: 0,
    revision: 'rev-1',
    isEmpty: false,
    commentCount: 0,
    slackChannels: '',
    deleteUser: undefined as unknown as IPage['deleteUser'],
    deletedAt: undefined as unknown as IPage['deletedAt'],
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as unknown as IPage & { _id: { toString(): string } };
  savedPaths.set(page._id.toString(), page.path);
  savedGrants.set(page._id.toString(), {
    grant: page.grant,
    grantedGroups: page.grantedGroups,
    grantedUsers: page.grantedUsers,
  });
  if (page.revision == null) {
    savedRevisions.delete(page._id.toString());
  } else {
    savedRevisions.set(page._id.toString(), page.revision.toString());
  }
  return page;
};

/** Reads the pages buildPage saved, as the dispatcher reads them from the DB. */
const readSavedPages: ReadCurrentPageStates = async (pageIds) =>
  new Map(
    pageIds.flatMap((id) => {
      const grantState = savedGrants.get(id);
      return grantState == null
        ? []
        : [
            [
              id,
              { ...grantState, revisionId: savedRevisions.get(id) },
            ] as const,
          ];
    }),
  );

const publicGrant: PageGrantState = {
  grant: PageGrant.GRANT_PUBLIC,
  grantedGroups: [],
  grantedUsers: [],
};

const ownerGrant: PageGrantState = {
  grant: PageGrant.GRANT_OWNER,
  grantedGroups: [],
  grantedUsers: [],
};

/** A mapper whose namespaces follow the grant it is given. */
const buildGrantMapper = (): VaultNamespaceMapper => {
  const namespacesByGrant = new Map<number, string[]>([
    [PageGrant.GRANT_PUBLIC, ['public']],
    [PageGrant.GRANT_OWNER, ['only-me']],
    [PageGrant.GRANT_USER_GROUP, ['group-g1', 'group-g2']],
  ]);
  const mapper = mock<VaultNamespaceMapper>();
  mapper.computePageNamespaces.mockImplementation((page) => ({
    current: namespacesByGrant.get(page.grant) ?? [],
  }));
  return mapper;
};

/** Admits the page at its saved path, by its saved grant, as the gate reads them from the DB. */
const admitAsSaved = (pageId: string): Admission => {
  const grantState = savedGrants.get(pageId);
  return grantState == null
    ? { kind: 'gone' }
    : { kind: 'write', pagePath: savedPaths.get(pageId) ?? '', grantState };
};

/** A gate that admits every page at its saved path, under no rename, unless told otherwise. */
const buildGate = (admission?: Admission): MockProxy<RenameGate> => {
  const gate = mock<RenameGate>();
  gate.admit.mockImplementation(
    async (pageId) => admission ?? admitAsSaved(pageId),
  );
  gate.renamesInProgress.mockResolvedValue([]);
  return gate;
};

/** A lightweight VaultNamespaceMapper stub that returns predetermined namespaces. */
const buildMapper = (options: { current: string[]; previous?: string[] }) => ({
  computeAccessibleNamespaces: vi.fn(),
  computePageNamespaces: vi.fn().mockReturnValue({
    current: options.current,
    previous: options.previous,
  }),
});

/** `"<op> <namespace>"` of every written instruction, in write order. */
const writtenOpsByNamespace = (createSpy: MockInstance): string[] =>
  createSpy.mock.calls.map((c) => `${c[0].op} ${c[0].payload.namespace}`);

/** `"<op> <namespace> <path or prefixes>"` of every written instruction, in write order. */
const writtenTargets = (createSpy: MockInstance): string[] =>
  createSpy.mock.calls.map((c) =>
    c[0].op === 'rename-prefix'
      ? `rename-prefix ${c[0].payload.namespace} ${c[0].payload.oldPrefix}->${c[0].payload.newPrefix}`
      : `${c[0].op} ${c[0].payload.namespace} ${c[0].payload.pagePath}`,
  );

/** A dispatcher whose first gate decision waits until the test resolves it. */
const buildDispatcherWithWaitingAdmit = async (
  mapper: VaultNamespaceMapper,
) => {
  const { createVaultDispatcher } = await import('./vault-dispatcher');
  const gate = buildGate();
  const firstAdmission = Promise.withResolvers<Admission>();
  gate.admit.mockReturnValueOnce(firstAdmission.promise);
  return {
    dispatcher: createVaultDispatcher(mapper, gate, readSavedPages),
    firstAdmission,
  };
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('VaultDispatcher', () => {
  let createSpy: MockInstance;

  beforeEach(async () => {
    vi.useFakeTimers();
    const VaultInstruction = await getVaultInstruction();
    createSpy = vi
      .mocked(VaultInstruction.create)
      .mockResolvedValue({} as never);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    savedPaths.clear();
    savedGrants.clear();
    savedRevisions.clear();
  });

  // -------------------------------------------------------------------------
  // create event → upsert
  // -------------------------------------------------------------------------

  describe('onPageChanged — create event', () => {
    it('enqueues an upsert instruction for each current namespace when create event fires (after coalesce window expires below threshold)', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['public'] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());

      const page = buildPage({ path: '/hello' });
      await dispatcher.onPageChanged({
        type: 'create',
        page,
        revisionId: 'rev-001',
      });

      // Advance the coalesce timer so the single entry is flushed as upsert.
      await vi.runAllTimersAsync();

      expect(createSpy).toHaveBeenCalledOnce();
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          op: 'upsert',
          payload: expect.objectContaining({
            namespace: 'public',
            pageId: 'page-id-001',
            pagePath: '/hello',
            revisionId: 'rev-001',
          }),
        }),
      );
    });

    it('writes one upsert per current namespace when a page belongs to multiple namespaces', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['group-g1', 'group-g2'] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());

      const page = buildPage({ path: '/multi' });
      await dispatcher.onPageChanged({
        type: 'create',
        page,
        revisionId: 'rev-002',
      });
      await vi.runAllTimersAsync();

      // One upsert per namespace
      expect(createSpy).toHaveBeenCalledTimes(2);
      const calls = createSpy.mock.calls.map((c) => c[0].payload.namespace);
      expect(calls).toContain('group-g1');
      expect(calls).toContain('group-g2');
    });
  });

  // -------------------------------------------------------------------------
  // null revision page skip (task 18.2)
  // -------------------------------------------------------------------------

  describe('onPageChanged — null/empty revisionId skip', () => {
    it('does NOT emit any instruction when type=create and revisionId is empty string', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['public'] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());

      const page = buildPage({ path: '/auto-generated' });
      await dispatcher.onPageChanged({
        type: 'create',
        page,
        revisionId: '',
      });

      // Advance the coalesce timer — no instruction should be written.
      await vi.runAllTimersAsync();

      expect(createSpy).not.toHaveBeenCalled();
    });

    it('does NOT emit any instruction when type=create and revisionId is undefined', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['public'] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());

      const page = buildPage({ path: '/auto-generated' });
      await dispatcher.onPageChanged({
        type: 'create',
        page,
        // revisionId intentionally omitted (undefined)
      });

      await vi.runAllTimersAsync();

      expect(createSpy).not.toHaveBeenCalled();
    });

    it('does NOT emit any instruction when type=update and revisionId is undefined', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['public'] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());

      const page = buildPage({ path: '/auto-generated' });
      await dispatcher.onPageChanged({
        type: 'update',
        page,
        // revisionId intentionally omitted (undefined)
      });

      await vi.runAllTimersAsync();

      expect(createSpy).not.toHaveBeenCalled();
    });

    it('does NOT emit an acl-change upsert instruction when revisionId is empty string (remove instructions are still emitted)', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['group-new'] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());

      const page = buildPage({ path: '/acl-no-revision' });
      await dispatcher.onPageChanged({
        type: 'acl-change',
        page,
        revisionId: '',
        previousNamespaces: ['public'],
      });

      // The remove for 'public' should still be emitted.
      expect(createSpy).toHaveBeenCalledOnce();
      const call = createSpy.mock.calls[0][0];
      expect(call.op).toBe('remove');

      // No upsert for 'group-new'.
      const upsertCalls = createSpy.mock.calls.filter(
        (c) => c[0].op === 'upsert',
      );
      expect(upsertCalls).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // delete event → remove
  // -------------------------------------------------------------------------

  describe('onPageChanged — delete event', () => {
    it('emits a remove instruction immediately (no coalescing) for each current namespace', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['public'] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());

      const page = buildPage({ path: '/deleted-page' });
      await dispatcher.onPageChanged({ type: 'delete', page });

      // remove must be written synchronously, not waiting for a timer
      expect(createSpy).toHaveBeenCalledOnce();
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          op: 'remove',
          payload: expect.objectContaining({
            namespace: 'public',
            pageId: 'page-id-001',
            pagePath: '/deleted-page',
          }),
        }),
      );
    });

    it('emits one remove per current namespace when the page belonged to multiple', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['group-a', 'group-b'] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());

      await dispatcher.onPageChanged({ type: 'delete', page: buildPage() });

      expect(createSpy).toHaveBeenCalledTimes(2);
      const ops = createSpy.mock.calls.map((c) => c[0].op);
      expect(ops).toEqual(['remove', 'remove']);
    });

    it('removes at the path on every side of the renames over it, which move the folder before the pages', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const gate = buildGate();
      gate.renamesInProgress.mockResolvedValue([
        { fromPath: '/a', toPath: '/b' },
      ]);
      const dispatcher = createVaultDispatcher(
        buildMapper({ current: ['public'] }),
        gate,
      );

      await dispatcher.onPageChanged({
        type: 'delete',
        page: buildPage({ path: '/a/x' }),
      });

      expect(writtenTargets(createSpy).sort()).toEqual([
        'remove public /a/x',
        'remove public /b/x',
      ]);
    });

    it('also removes from the namespaces of the grant stored now, when it changed after the deletion read the page', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const eventPage = buildPage({
        path: '/trash/x',
        grant: PageGrant.GRANT_OWNER,
      });
      // A grant change saved after the deletion read the page
      savedGrants.set(eventPage._id.toString(), publicGrant);
      const dispatcher = createVaultDispatcher(
        buildGrantMapper(),
        buildGate(),
        readSavedPages,
      );

      await dispatcher.onPageChanged({ type: 'delete', page: eventPage });

      expect(writtenTargets(createSpy).sort()).toEqual([
        'remove only-me /trash/x',
        'remove public /trash/x',
      ]);
    });

    it('removes from the namespaces of the event grant when the page is no longer in the DB', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const eventPage = buildPage({ path: '/x', grant: PageGrant.GRANT_OWNER });
      savedGrants.delete(eventPage._id.toString());
      const dispatcher = createVaultDispatcher(
        buildGrantMapper(),
        buildGate(),
        readSavedPages,
      );

      await dispatcher.onPageChanged({ type: 'delete', page: eventPage });

      expect(writtenTargets(createSpy)).toEqual(['remove only-me /x']);
    });

    it('still removes at the event path when the rename lookup fails', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const gate = buildGate();
      gate.renamesInProgress.mockRejectedValue(new Error('db down'));
      const dispatcher = createVaultDispatcher(
        buildMapper({ current: ['public'] }),
        gate,
      );

      await expect(
        dispatcher.onPageChanged({
          type: 'delete',
          page: buildPage({ path: '/a/x' }),
        }),
      ).resolves.toBeUndefined();

      expect(writtenTargets(createSpy)).toEqual(['remove public /a/x']);
    });
  });

  // -------------------------------------------------------------------------
  // acl-change event → remove (previous) + upsert (current)
  // -------------------------------------------------------------------------

  describe('onPageChanged — acl-change event', () => {
    it('emits one remove per previous namespace and one upsert per current namespace', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['group-new'] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());

      const page = buildPage({ path: '/acl-page' });
      await dispatcher.onPageChanged({
        type: 'acl-change',
        page,
        revisionId: 'rev-acl',
        previousNamespaces: ['public'],
      });

      // 1 remove (public) + 1 upsert (group-new)
      expect(createSpy).toHaveBeenCalledTimes(2);

      const removeCall = createSpy.mock.calls.find((c) => c[0].op === 'remove');
      expect(removeCall?.[0].payload.namespace).toBe('public');

      const upsertCall = createSpy.mock.calls.find((c) => c[0].op === 'upsert');
      expect(upsertCall?.[0].payload.namespace).toBe('group-new');
      expect(upsertCall?.[0].payload.revisionId).toBe('rev-acl');
    });

    it('emits removes for all previous namespaces when there are multiple', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['public'] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());

      await dispatcher.onPageChanged({
        type: 'acl-change',
        page: buildPage(),
        previousNamespaces: ['group-old1', 'group-old2'],
      });

      const removes = createSpy.mock.calls.filter((c) => c[0].op === 'remove');
      expect(removes).toHaveLength(2);
      const removedNs = removes.map((c) => c[0].payload.namespace);
      expect(removedNs).toContain('group-old1');
      expect(removedNs).toContain('group-old2');
    });
  });

  describe('onPageChanged — acl-change keeps namespaces the page stays in', () => {
    it('writes no remove for a previous namespace that is also a current one', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['group-kept', 'group-new'] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());

      await dispatcher.onPageChanged({
        type: 'acl-change',
        page: buildPage(),
        revisionId: 'rev-acl',
        previousNamespaces: ['group-kept', 'group-dropped'],
      });
      await vi.runAllTimersAsync();

      expect(writtenOpsByNamespace(createSpy)).toEqual([
        'remove group-dropped',
        'upsert group-kept',
        'upsert group-new',
      ]);
    });

    it('only upserts when the page left no namespace', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['public'] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());

      await dispatcher.onPageChanged({
        type: 'acl-change',
        page: buildPage(),
        revisionId: 'rev-acl',
        previousNamespaces: ['public'],
      });
      await vi.runAllTimersAsync();

      expect(writtenOpsByNamespace(createSpy)).toEqual(['upsert public']);
    });
  });

  describe('an upsert still waiting in the coalesce window', () => {
    const bufferUpsertInPublic = async (
      dispatcher: VaultDispatcher,
      mapper: ReturnType<typeof buildMapper>,
    ): Promise<void> => {
      mapper.computePageNamespaces.mockReturnValueOnce({ current: ['public'] });
      await dispatcher.onPageChanged({
        type: 'update',
        page: buildPage({ path: '/buffered' }),
        revisionId: 'rev-1',
      });
    };

    it('is not written after an acl-change removed the page from that namespace', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['user-u1-only-me'] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());
      await bufferUpsertInPublic(dispatcher, mapper);

      await dispatcher.onPageChanged({
        type: 'acl-change',
        page: buildPage({ path: '/buffered' }),
        revisionId: 'rev-1',
        previousNamespaces: ['public'],
      });
      await vi.runAllTimersAsync();

      expect(writtenOpsByNamespace(createSpy)).toEqual([
        'remove public',
        'upsert user-u1-only-me',
      ]);
    });

    it('is not written after the page was deleted', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['public'] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());
      await bufferUpsertInPublic(dispatcher, mapper);

      await dispatcher.onPageChanged({
        type: 'delete',
        page: buildPage({ path: '/buffered' }),
      });
      await vi.runAllTimersAsync();

      expect(writtenOpsByNamespace(createSpy)).toEqual(['remove public']);
    });

    it('is not written after the page was deleted, in a namespace only the grant stored now puts it in', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const dispatcher = createVaultDispatcher(
        buildGrantMapper(),
        buildGate(),
        readSavedPages,
      );
      // Saved as public, so the update waits in the public namespace.
      const page = buildPage({ path: '/buffered', ...publicGrant });
      await dispatcher.onPageChanged({
        type: 'update',
        page,
        revisionId: 'rev-1',
      });

      // The deletion read the page while it was still only-me.
      await dispatcher.onPageChanged({
        type: 'delete',
        page: { ...page, ...ownerGrant },
      });
      await vi.runAllTimersAsync();

      expect(writtenTargets(createSpy).sort()).toEqual([
        'remove only-me /buffered',
        'remove public /buffered',
      ]);
    });

    it('is not written at the old path after the page was renamed', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['public'] });
      const dispatcher = createVaultDispatcher(
        mapper,
        buildGate(),
        readSavedPages,
      );
      await bufferUpsertInPublic(dispatcher, mapper);

      await dispatcher.onPageRenamed({
        page: buildPage({ path: '/renamed' }),
        oldPath: '/buffered',
        newPath: '/renamed',
      });
      await vi.runAllTimersAsync();

      const upsertedPaths = createSpy.mock.calls
        .filter((c) => c[0].op === 'upsert')
        .map((c) => c[0].payload.pagePath);
      expect(upsertedPaths).toEqual(['/renamed']);
    });

    it('is still written for another page in the same namespace', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['public'] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());
      await bufferUpsertInPublic(dispatcher, mapper);

      await dispatcher.onPageChanged({
        type: 'delete',
        page: buildPage({
          _id: { toString: () => 'another-page' },
          path: '/another',
        }),
      });
      await vi.runAllTimersAsync();

      expect(writtenOpsByNamespace(createSpy)).toEqual([
        'remove public',
        'upsert public',
      ]);
    });
  });

  // -------------------------------------------------------------------------
  // onPageRenamed — single-page rename → remove (oldPath) + upsert (newPath)
  // -------------------------------------------------------------------------

  describe('onPageRenamed — single-page rename', () => {
    it('emits a remove at oldPath and an upsert at newPath for each namespace', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['public'] });
      const dispatcher = createVaultDispatcher(
        mapper,
        buildGate(),
        readSavedPages,
      );

      // page reflects the post-rename state (path === newPath).
      const page = buildPage({ path: '/test', revision: 'rev-rename' });
      await dispatcher.onPageRenamed({
        page,
        oldPath: '/Untitled-1',
        newPath: '/test',
      });

      // 1 remove (old path) + 1 upsert (new path) for the single namespace.
      expect(createSpy).toHaveBeenCalledTimes(2);

      const removeCall = createSpy.mock.calls.find((c) => c[0].op === 'remove');
      expect(removeCall?.[0].payload).toEqual(
        expect.objectContaining({
          namespace: 'public',
          pageId: 'page-id-001',
          pagePath: '/Untitled-1',
        }),
      );

      const upsertCall = createSpy.mock.calls.find((c) => c[0].op === 'upsert');
      expect(upsertCall?.[0].payload).toEqual(
        expect.objectContaining({
          namespace: 'public',
          pageId: 'page-id-001',
          pagePath: '/test',
          revisionId: 'rev-rename',
        }),
      );
    });

    it('emits a remove+upsert pair per namespace when the page belongs to multiple namespaces', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['group-g1', 'group-g2'] });
      const dispatcher = createVaultDispatcher(
        mapper,
        buildGate(),
        readSavedPages,
      );

      await dispatcher.onPageRenamed({
        page: buildPage({ path: '/new' }),
        oldPath: '/old',
        newPath: '/new',
      });

      // 2 namespaces × (remove + upsert) = 4 instructions.
      expect(createSpy).toHaveBeenCalledTimes(4);

      const removes = createSpy.mock.calls.filter((c) => c[0].op === 'remove');
      const upserts = createSpy.mock.calls.filter((c) => c[0].op === 'upsert');
      expect(removes.map((c) => c[0].payload.namespace).sort()).toEqual([
        'group-g1',
        'group-g2',
      ]);
      expect(upserts.map((c) => c[0].payload.namespace).sort()).toEqual([
        'group-g1',
        'group-g2',
      ]);
      // All removes target the old path; all upserts target the new path.
      expect(removes.every((c) => c[0].payload.pagePath === '/old')).toBe(true);
      expect(upserts.every((c) => c[0].payload.pagePath === '/new')).toBe(true);
    });

    it('upserts the version the page has when written, not the one the event carries', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const dispatcher = createVaultDispatcher(
        buildMapper({ current: ['public'] }),
        buildGate(),
        readSavedPages,
      );
      const renamed = buildPage({ path: '/new', revision: 'rev-1' });
      // Edited after the rename read the page: the newer version is already
      // waiting in the coalesce window when the rename arrives.
      await dispatcher.onPageChanged({
        type: 'update',
        page: buildPage({ path: '/new', revision: 'rev-2' }),
        revisionId: 'rev-2',
      });

      await dispatcher.onPageRenamed({
        page: renamed,
        oldPath: '/old',
        newPath: '/new',
      });
      await vi.runAllTimersAsync();

      expect(
        createSpy.mock.calls
          .filter((c) => c[0].op === 'upsert')
          .map((c) => c[0].payload),
      ).toEqual([
        {
          namespace: 'public',
          pageId: 'page-id-001',
          pagePath: '/new',
          revisionId: 'rev-2',
        },
      ]);
    });

    it('still removes the old path when the page has no revision (upsert skipped)', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['public'] });
      const dispatcher = createVaultDispatcher(
        mapper,
        buildGate(),
        readSavedPages,
      );

      await dispatcher.onPageRenamed({
        page: buildPage({ path: '/new', revision: undefined }),
        oldPath: '/old',
        newPath: '/new',
      });

      // Only the remove of the old path — no upsert without a revision.
      expect(createSpy).toHaveBeenCalledOnce();
      expect(createSpy.mock.calls[0][0].op).toBe('remove');
      expect(createSpy.mock.calls[0][0].payload.pagePath).toBe('/old');
    });
  });

  describe('onPagesRelocated', () => {
    const relocated = (
      id: string,
      pagePath: string,
      revision = 'rev-1',
      overrides: Partial<IPage> = {},
    ) => ({
      page: buildPage({
        _id: { toString: () => id },
        path: pagePath,
        revision,
        ...overrides,
      }),
      pagePath,
    });

    const bulkUpserts = () =>
      createSpy.mock.calls
        .map((c) => c[0])
        .filter((instruction) => instruction.op === 'bulk-upsert');

    it('writes one bulk-upsert per namespace with the pages at their new paths', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const dispatcher = createVaultDispatcher(
        buildGrantMapper(),
        buildGate(),
        readSavedPages,
      );

      await dispatcher.onPagesRelocated({
        pages: [
          relocated('p1', '/b/one'),
          relocated('p2', '/b/two', 'rev-2'),
          relocated('p3', '/b/three', 'rev-3', {
            grant: PageGrant.GRANT_USER_GROUP,
          }),
        ],
      });

      expect(createSpy).toHaveBeenCalledTimes(3);
      const byNamespace = new Map(
        bulkUpserts().map((i) => [i.payload.namespace, i.payload.entries]),
      );
      expect(byNamespace.get('public')).toEqual([
        { pageId: 'p1', pagePath: '/b/one', revisionId: 'rev-1' },
        { pageId: 'p2', pagePath: '/b/two', revisionId: 'rev-2' },
      ]);
      expect(byNamespace.get('group-g1')).toEqual([
        { pageId: 'p3', pagePath: '/b/three', revisionId: 'rev-3' },
      ]);
      expect(byNamespace.get('group-g2')).toEqual([
        { pageId: 'p3', pagePath: '/b/three', revisionId: 'rev-3' },
      ]);
    });

    it('does not consult the rename gate', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const gate = buildGate({
        kind: 'held',
        pagePath: '/x',
        grantState: publicGrant,
        renames: [],
      });
      const dispatcher = createVaultDispatcher(
        buildMapper({ current: ['public'] }),
        gate,
        readSavedPages,
      );

      await dispatcher.onPagesRelocated({ pages: [relocated('p1', '/b/one')] });

      expect(gate.admit).not.toHaveBeenCalled();
      expect(writtenOpsByNamespace(createSpy)).toEqual(['bulk-upsert public']);
    });

    it('splits more pages than CHUNK_SIZE into several instructions', async () => {
      const { createVaultDispatcher, CHUNK_SIZE } = await import(
        './vault-dispatcher'
      );
      const dispatcher = createVaultDispatcher(
        buildMapper({ current: ['public'] }),
        buildGate(),
        readSavedPages,
      );
      const total = CHUNK_SIZE + 1;

      await dispatcher.onPagesRelocated({
        pages: Array.from({ length: total }, (_, i) =>
          relocated(`p${i}`, `/b/${i}`),
        ),
      });

      const sizes = bulkUpserts().map((i) => i.payload.entries.length);
      expect(sizes.sort((a, b) => a - b)).toEqual([1, CHUNK_SIZE]);
    });

    it('does not write a pending upsert at the old path afterwards', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['public'] });
      const dispatcher = createVaultDispatcher(
        mapper,
        buildGate(),
        readSavedPages,
      );
      await dispatcher.onPageChanged({
        type: 'update',
        page: buildPage({ path: '/a/one' }),
        revisionId: 'rev-1',
      });

      await dispatcher.onPagesRelocated({
        pages: [relocated('page-id-001', '/b/one')],
      });
      await vi.runAllTimersAsync();

      expect(writtenOpsByNamespace(createSpy)).toEqual(['bulk-upsert public']);
      expect(bulkUpserts()[0].payload.entries[0].pagePath).toBe('/b/one');
    });

    it('writes the version the page has when written, not the one the batch read', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const dispatcher = createVaultDispatcher(
        buildMapper({ current: ['public'] }),
        buildGate(),
        readSavedPages,
      );
      const readByTheBatch = relocated('page-id-001', '/b/one', 'rev-1');
      // A newer version, released when the rename finished, is already
      // waiting in the coalesce window when the rewrite arrives.
      await dispatcher.onPageChanged({
        type: 'update',
        page: buildPage({ path: '/b/one', revision: 'rev-2' }),
        revisionId: 'rev-2',
      });

      await dispatcher.onPagesRelocated({ pages: [readByTheBatch] });
      await vi.runAllTimersAsync();

      expect(createSpy.mock.calls.map((c) => c[0].payload)).toEqual([
        {
          namespace: 'public',
          entries: [
            { pageId: 'page-id-001', pagePath: '/b/one', revisionId: 'rev-2' },
          ],
        },
      ]);
    });

    it('does not rewrite a page that has no revision when written, and still rewrites the others', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const dispatcher = createVaultDispatcher(
        buildMapper({ current: ['public'] }),
        buildGate(),
        readSavedPages,
      );

      await dispatcher.onPagesRelocated({
        pages: [
          relocated('p1', '/b/one'),
          relocated('p2', '/b/two', 'rev-2', { revision: undefined }),
        ],
      });

      expect(createSpy.mock.calls.map((c) => c[0].payload)).toEqual([
        {
          namespace: 'public',
          entries: [{ pageId: 'p1', pagePath: '/b/one', revisionId: 'rev-1' }],
        },
      ]);
    });

    it('keeps the pending upsert of a page that was not relocated', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['public'] });
      const dispatcher = createVaultDispatcher(
        mapper,
        buildGate(),
        readSavedPages,
      );
      await dispatcher.onPageChanged({
        type: 'update',
        page: buildPage({ path: '/a/one' }),
        revisionId: 'rev-1',
      });
      await dispatcher.onPageChanged({
        type: 'update',
        page: buildPage({
          _id: { toString: () => 'other-page' },
          path: '/other',
        }),
        revisionId: 'rev-2',
      });

      await dispatcher.onPagesRelocated({
        pages: [relocated('page-id-001', '/b/one')],
      });
      await vi.runAllTimersAsync();

      expect(writtenOpsByNamespace(createSpy).sort()).toEqual([
        'bulk-upsert public',
        'upsert public',
      ]);
      expect(
        createSpy.mock.calls.find((c) => c[0].op === 'upsert')?.[0].payload
          .pagePath,
      ).toBe('/other');
    });
  });

  // -------------------------------------------------------------------------
  // Coalesce: 100+ upserts in same namespace → bulk-upsert
  // -------------------------------------------------------------------------

  describe('coalesce — high-frequency upserts collapse into bulk-upsert', () => {
    it('emits a bulk-upsert when 100+ upsert events arrive within the coalesce window', async () => {
      const { createVaultDispatcher, COALESCE_THRESHOLD } = await import(
        './vault-dispatcher'
      );
      const mapper = buildMapper({ current: ['public'] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());

      // Enqueue COALESCE_THRESHOLD events for the same namespace.
      await Promise.all(
        Array.from({ length: COALESCE_THRESHOLD }, (_, i) => {
          const page = buildPage({
            _id: { toString: () => `page-${i}` },
            path: `/page/${i}`,
          });
          return dispatcher.onPageChanged({
            type: 'create',
            page,
            revisionId: `rev-${i}`,
          });
        }),
      );

      // Advance the timer to trigger the flush.
      await vi.runAllTimersAsync();

      // All writes should have been merged into bulk-upsert instruction(s).
      const calls = createSpy.mock.calls;
      const bulkCalls = calls.filter((c) => c[0].op === 'bulk-upsert');
      const upsertCalls = calls.filter((c) => c[0].op === 'upsert');

      expect(bulkCalls.length).toBeGreaterThan(0);
      expect(upsertCalls).toHaveLength(0);

      // Total entries across all bulk-upsert calls should equal COALESCE_THRESHOLD.
      const totalEntries = bulkCalls.reduce(
        (sum, c) => sum + (c[0].payload.entries?.length ?? 0),
        0,
      );
      expect(totalEntries).toBe(COALESCE_THRESHOLD);
    });
  });

  // -------------------------------------------------------------------------
  // Coalesce: events below threshold are individual upserts
  // -------------------------------------------------------------------------

  describe('coalesce — events below threshold are individual upserts', () => {
    it('emits individual upsert instructions when fewer than 100 events arrive within the window', async () => {
      const { createVaultDispatcher, COALESCE_THRESHOLD } = await import(
        './vault-dispatcher'
      );
      const mapper = buildMapper({ current: ['public'] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());

      const eventCount = COALESCE_THRESHOLD - 1; // 99 events
      await Promise.all(
        Array.from({ length: eventCount }, (_, i) => {
          const page = buildPage({
            _id: { toString: () => `page-${i}` },
            path: `/page/${i}`,
          });
          return dispatcher.onPageChanged({
            type: 'create',
            page,
            revisionId: `rev-${i}`,
          });
        }),
      );

      // Advance the timer.
      await vi.runAllTimersAsync();

      const calls = createSpy.mock.calls;
      const bulkCalls = calls.filter((c) => c[0].op === 'bulk-upsert');
      const upsertCalls = calls.filter((c) => c[0].op === 'upsert');

      expect(bulkCalls).toHaveLength(0);
      expect(upsertCalls).toHaveLength(eventCount);
    });
  });

  // -------------------------------------------------------------------------
  // Coalesce: events from distinct namespaces are not merged
  // -------------------------------------------------------------------------

  describe('coalesce — separate namespaces are not merged', () => {
    it('keeps events for different namespaces in separate coalesce buffers', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');

      // Mapper returns a different namespace per call based on the page path.
      let callCount = 0;
      const mapper = {
        computeAccessibleNamespaces: vi.fn(),
        computePageNamespaces: vi.fn().mockImplementation(() => {
          callCount++;
          return { current: [callCount % 2 === 0 ? 'group-a' : 'group-b'] };
        }),
      };
      const dispatcher = createVaultDispatcher(mapper, buildGate());

      // 1 event for each namespace — both are below threshold individually.
      await dispatcher.onPageChanged({
        type: 'create',
        page: buildPage(),
        revisionId: 'r1',
      });
      await dispatcher.onPageChanged({
        type: 'create',
        page: buildPage(),
        revisionId: 'r2',
      });
      await vi.runAllTimersAsync();

      // Neither namespace reached the threshold, so upserts (not bulk-upsert) are expected.
      const bulkCalls = createSpy.mock.calls.filter(
        (c) => c[0].op === 'bulk-upsert',
      );
      expect(bulkCalls).toHaveLength(0);

      const upsertNamespaces = createSpy.mock.calls
        .filter((c) => c[0].op === 'upsert')
        .map((c) => c[0].payload.namespace);

      expect(upsertNamespaces).toContain('group-a');
      expect(upsertNamespaces).toContain('group-b');
    });
  });

  // -------------------------------------------------------------------------
  // onBulkOperation — rename-prefix
  // -------------------------------------------------------------------------

  describe('onBulkOperation — rename-prefix', () => {
    it('emits one rename-prefix instruction per affected namespace', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: [] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());

      await dispatcher.onBulkOperation({
        type: 'rename-prefix',
        namespaces: ['public', 'group-eng'],
        oldPrefix: '/old/parent',
        newPrefix: '/new/parent',
      });

      expect(createSpy).toHaveBeenCalledTimes(2);
      const ops = createSpy.mock.calls.map((c) => c[0].op);
      expect(ops).toEqual(['rename-prefix', 'rename-prefix']);

      const namespaces = createSpy.mock.calls.map(
        (c) => c[0].payload.namespace,
      );
      expect(namespaces).toContain('public');
      expect(namespaces).toContain('group-eng');

      // Each call should carry the correct prefix values.
      for (const call of createSpy.mock.calls) {
        expect(call[0].payload.oldPrefix).toBe('/old/parent');
        expect(call[0].payload.newPrefix).toBe('/new/parent');
      }
    });

    it('emits exactly one rename-prefix even when hundreds of descendants exist (namespace-level, not page-level)', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: [] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());

      // Only one namespace affected, regardless of descendant page count.
      await dispatcher.onBulkOperation({
        type: 'rename-prefix',
        namespaces: ['public'],
        oldPrefix: '/old',
        newPrefix: '/new',
      });

      expect(createSpy).toHaveBeenCalledOnce();
      expect(createSpy.mock.calls[0][0].op).toBe('rename-prefix');
    });

    it('reports the namespaces whose rename-prefix could not be written, even after the retry', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const dispatcher = createVaultDispatcher(
        buildMapper({ current: [] }),
        buildGate(),
      );
      createSpy.mockImplementation(async (instruction) => {
        if (instruction.payload.namespace === 'group-eng') {
          throw new Error('write failed');
        }
        return {} as never;
      });

      const notWritten = await dispatcher.onBulkOperation({
        type: 'rename-prefix',
        namespaces: ['public', 'group-eng'],
        oldPrefix: '/old',
        newPrefix: '/new',
      });

      expect(notWritten).toEqual(['group-eng']);
    });

    it('writes an upsert still waiting in the coalesce window to the new path', async () => {
      const { createVaultDispatcher, COALESCE_WINDOW_MS } = await import(
        './vault-dispatcher'
      );
      const dispatcher = createVaultDispatcher(
        buildMapper({ current: ['public'] }),
        buildGate(),
      );

      await dispatcher.onPageChanged({
        type: 'update',
        page: buildPage({ path: '/old/parent/child' }),
        revisionId: 'rev-1',
      });
      await dispatcher.onPageChanged({
        type: 'update',
        page: buildPage({
          _id: { toString: () => 'page-id-002' },
          path: '/old/parentheses',
        }),
        revisionId: 'rev-2',
      });
      await dispatcher.onBulkOperation({
        type: 'rename-prefix',
        namespaces: ['public'],
        oldPrefix: '/old/parent',
        newPrefix: '/new/parent',
      });
      await vi.advanceTimersByTimeAsync(COALESCE_WINDOW_MS + 1);

      const upsertPaths = createSpy.mock.calls
        .filter((c) => c[0].op === 'upsert')
        .map((c) => c[0].payload.pagePath)
        .sort();
      expect(upsertPaths).toEqual(['/new/parent/child', '/old/parentheses']);
    });
  });

  // -------------------------------------------------------------------------
  // coalesce window boundary: event arriving after window expires is a new window
  // -------------------------------------------------------------------------

  describe('coalesce window boundary', () => {
    it('events arriving after the coalesce window has flushed start a fresh window', async () => {
      const { createVaultDispatcher, COALESCE_WINDOW_MS } = await import(
        './vault-dispatcher'
      );
      const mapper = buildMapper({ current: ['public'] });
      const dispatcher = createVaultDispatcher(mapper, buildGate());

      // Single event in the first window → individual upsert after timer fires.
      await dispatcher.onPageChanged({
        type: 'create',
        page: buildPage(),
        revisionId: 'r1',
      });
      await vi.advanceTimersByTimeAsync(COALESCE_WINDOW_MS + 1);

      // One individual upsert from the first window.
      expect(createSpy).toHaveBeenCalledOnce();
      expect(createSpy.mock.calls[0][0].op).toBe('upsert');

      // Second event in a new window.
      createSpy.mockClear();
      await dispatcher.onPageChanged({
        type: 'create',
        page: buildPage(),
        revisionId: 'r2',
      });
      await vi.advanceTimersByTimeAsync(COALESCE_WINDOW_MS + 1);

      expect(createSpy).toHaveBeenCalledOnce();
      expect(createSpy.mock.calls[0][0].op).toBe('upsert');
    });
  });

  // -------------------------------------------------------------------------
  // The rename gate decides where create / update / acl-change write
  // -------------------------------------------------------------------------

  describe('onPageChanged — through the rename gate', () => {
    const held: Admission = {
      kind: 'held',
      pagePath: '/a/x',
      grantState: publicGrant,
      renames: [{ fromPath: '/a', toPath: '/b' }],
    };

    describe.each(['create', 'update'] as const)('%s', (type) => {
      it('writes at the path the gate read from the DB, with the event revision', async () => {
        const { createVaultDispatcher } = await import('./vault-dispatcher');
        const dispatcher = createVaultDispatcher(
          buildMapper({ current: ['public'] }),
          buildGate({
            kind: 'write',
            pagePath: '/db/path',
            grantState: publicGrant,
          }),
        );

        await dispatcher.onPageChanged({
          type,
          page: buildPage({ path: '/event/path' }),
          revisionId: 'rev-event',
        });
        await vi.runAllTimersAsync();

        expect(createSpy).toHaveBeenCalledOnce();
        expect(createSpy.mock.calls[0][0]).toMatchObject({
          op: 'upsert',
          payload: { pagePath: '/db/path', revisionId: 'rev-event' },
        });
      });

      it.each([
        ['held', held],
        ['gone', { kind: 'gone' } as const],
      ])('writes nothing when the gate answers %s', async (_, admission) => {
        const { createVaultDispatcher } = await import('./vault-dispatcher');
        const dispatcher = createVaultDispatcher(
          buildMapper({ current: ['public'] }),
          buildGate(admission),
        );

        await dispatcher.onPageChanged({
          type,
          page: buildPage({ path: '/a/x' }),
          revisionId: 'rev-1',
        });
        await vi.runAllTimersAsync();

        expect(createSpy).not.toHaveBeenCalled();
      });
    });

    describe('acl-change that left a namespace', () => {
      const aclChange = {
        type: 'acl-change',
        revisionId: 'rev-1',
        previousNamespaces: ['public', 'group-kept'],
      } as const;

      it('removes at the event path and at the path the gate read from the DB, and upserts at the latter', async () => {
        const { createVaultDispatcher } = await import('./vault-dispatcher');
        const dispatcher = createVaultDispatcher(
          buildMapper({ current: ['group-kept'] }),
          buildGate({
            kind: 'write',
            pagePath: '/db/path',
            grantState: publicGrant,
          }),
        );

        await dispatcher.onPageChanged({
          ...aclChange,
          page: buildPage({ path: '/event/path' }),
        });
        await vi.runAllTimersAsync();

        expect(writtenTargets(createSpy).sort()).toEqual([
          'remove public /db/path',
          'remove public /event/path',
          'upsert group-kept /db/path',
        ]);
      });

      it('removes at the path on every side of the holding renames and upserts nothing when held', async () => {
        const { createVaultDispatcher } = await import('./vault-dispatcher');
        const dispatcher = createVaultDispatcher(
          buildMapper({ current: ['group-kept'] }),
          buildGate({
            kind: 'held',
            pagePath: '/a/x/y',
            grantState: publicGrant,
            renames: [
              { fromPath: '/a', toPath: '/b' },
              { fromPath: '/a/x', toPath: '/c' },
            ],
          }),
        );

        await dispatcher.onPageChanged({
          ...aclChange,
          page: buildPage({ path: '/a/x/y' }),
        });
        await vi.runAllTimersAsync();

        expect(writtenTargets(createSpy).sort()).toEqual([
          'remove public /a/x/y',
          'remove public /b/x/y',
          'remove public /c/y',
        ]);
      });

      it('removes at both sides of a stopped rename the page is in, and upserts only at the path the gate read', async () => {
        const { createVaultDispatcher } = await import('./vault-dispatcher');
        const gate = buildGate({
          kind: 'write',
          pagePath: '/from/x',
          grantState: publicGrant,
        });
        gate.renamesInProgress.mockResolvedValue([
          { fromPath: '/from', toPath: '/to' },
        ]);
        const dispatcher = createVaultDispatcher(
          buildMapper({ current: ['group-kept'] }),
          gate,
        );

        await dispatcher.onPageChanged({
          ...aclChange,
          page: buildPage({ path: '/from/x' }),
        });
        await vi.runAllTimersAsync();

        expect(writtenTargets(createSpy).sort()).toEqual([
          'remove public /from/x',
          'remove public /to/x',
          'upsert group-kept /from/x',
        ]);
      });

      it('removes at every side of both the holding renames and the stopped ones the page is in', async () => {
        const { createVaultDispatcher } = await import('./vault-dispatcher');
        const gate = buildGate({
          kind: 'held',
          pagePath: '/a/x/y',
          grantState: publicGrant,
          renames: [{ fromPath: '/a', toPath: '/b' }],
        });
        gate.renamesInProgress.mockResolvedValue([
          { fromPath: '/a/x', toPath: '/c' },
        ]);
        const dispatcher = createVaultDispatcher(
          buildMapper({ current: ['group-kept'] }),
          gate,
        );

        await dispatcher.onPageChanged({
          ...aclChange,
          page: buildPage({ path: '/a/x/y' }),
        });
        await vi.runAllTimersAsync();

        expect(writtenTargets(createSpy).sort()).toEqual([
          'remove public /a/x/y',
          'remove public /b/x/y',
          'remove public /c/y',
        ]);
      });

      it('removes at both sides of a rename that moved the page and finished while the gate read it', async () => {
        const { createVaultDispatcher } = await import('./vault-dispatcher');
        let renameRecorded = true;
        const gate = buildGate();
        gate.renamesInProgress.mockImplementation(async () =>
          renameRecorded ? [{ fromPath: '/from', toPath: '/to' }] : [],
        );
        gate.admit.mockImplementation(() => {
          renameRecorded = false;
          return Promise.resolve({
            kind: 'write',
            pagePath: '/to/x',
            grantState: publicGrant,
          });
        });
        const dispatcher = createVaultDispatcher(
          buildMapper({ current: ['group-kept'] }),
          gate,
        );

        await dispatcher.onPageChanged({
          ...aclChange,
          page: buildPage({ path: '/from/x' }),
        });
        await vi.runAllTimersAsync();

        expect(writtenTargets(createSpy).sort()).toEqual([
          'remove public /from/x',
          'remove public /to/x',
          'upsert group-kept /to/x',
        ]);
      });

      it('still removes and upserts at the path the gate read when the renames over the page cannot be read', async () => {
        const { createVaultDispatcher } = await import('./vault-dispatcher');
        const gate = buildGate({
          kind: 'write',
          pagePath: '/from/x',
          grantState: publicGrant,
        });
        gate.renamesInProgress.mockRejectedValue(new Error('db down'));
        const dispatcher = createVaultDispatcher(
          buildMapper({ current: ['group-kept'] }),
          gate,
        );

        await expect(
          dispatcher.onPageChanged({
            ...aclChange,
            page: buildPage({ path: '/from/x' }),
          }),
        ).resolves.toBeUndefined();
        await vi.runAllTimersAsync();

        expect(writtenTargets(createSpy).sort()).toEqual([
          'remove public /from/x',
          'upsert group-kept /from/x',
        ]);
      });

      it('removes a page gone from the DB from every previous namespace at the event path', async () => {
        const { createVaultDispatcher } = await import('./vault-dispatcher');
        const dispatcher = createVaultDispatcher(
          buildMapper({ current: ['group-kept'] }),
          buildGate({ kind: 'gone' }),
        );

        await dispatcher.onPageChanged({
          ...aclChange,
          page: buildPage({ path: '/event/path' }),
        });
        await vi.runAllTimersAsync();

        expect(writtenTargets(createSpy).sort()).toEqual([
          'remove group-kept /event/path',
          'remove public /event/path',
        ]);
      });
    });

    it('writes nothing for an acl-change that left no namespace when held', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const dispatcher = createVaultDispatcher(
        buildMapper({ current: ['public'] }),
        buildGate(held),
      );

      await dispatcher.onPageChanged({
        type: 'acl-change',
        page: buildPage({ path: '/a/x' }),
        revisionId: 'rev-1',
        previousNamespaces: ['public'],
      });
      await vi.runAllTimersAsync();

      expect(createSpy).not.toHaveBeenCalled();
    });

    it('writes at the event path as before when the gate fails', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const gate = buildGate();
      gate.admit.mockRejectedValue(new Error('db down'));
      const dispatcher = createVaultDispatcher(
        buildMapper({ current: ['group-new'] }),
        gate,
      );

      await expect(
        dispatcher.onPageChanged({
          type: 'update',
          page: buildPage({ path: '/event/update' }),
          revisionId: 'rev-1',
        }),
      ).resolves.toBeUndefined();
      await expect(
        dispatcher.onPageChanged({
          type: 'acl-change',
          page: buildPage({
            _id: { toString: () => 'page-id-002' },
            path: '/event/acl',
          }),
          revisionId: 'rev-2',
          previousNamespaces: ['public'],
        }),
      ).resolves.toBeUndefined();
      await vi.runAllTimersAsync();

      expect(writtenTargets(createSpy).sort()).toEqual([
        'remove public /event/acl',
        'upsert group-new /event/acl',
        'upsert group-new /event/update',
      ]);
    });

    it('still writes the rename instructions themselves while a page would be held', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const dispatcher = createVaultDispatcher(
        buildMapper({ current: ['public'] }),
        buildGate(held),
        readSavedPages,
      );

      await dispatcher.onPageRenamed({
        page: buildPage({ path: '/b' }),
        oldPath: '/a',
        newPath: '/b',
      });
      await dispatcher.onBulkOperation({
        type: 'rename-prefix',
        namespaces: ['public'],
        oldPrefix: '/a',
        newPrefix: '/b',
      });

      expect(writtenTargets(createSpy)).toEqual([
        'remove public /a',
        'upsert public /b',
        'rename-prefix public /a->/b',
      ]);
    });
  });

  describe('events for the same page answered by the gate out of order', () => {
    it('does not upsert into a namespace a later acl-change removed the page from', async () => {
      const mapper = buildMapper({ current: ['group-new'] });
      const { dispatcher, firstAdmission } =
        await buildDispatcherWithWaitingAdmit(mapper);

      mapper.computePageNamespaces.mockReturnValueOnce({ current: ['public'] });
      const update = dispatcher.onPageChanged({
        type: 'update',
        page: buildPage({ path: '/p' }),
        revisionId: 'rev-1',
      });
      const aclChange = dispatcher.onPageChanged({
        type: 'acl-change',
        page: buildPage({ path: '/p' }),
        revisionId: 'rev-2',
        previousNamespaces: ['public'],
      });
      await vi.advanceTimersByTimeAsync(0);
      firstAdmission.resolve({
        kind: 'write',
        pagePath: '/p',
        grantState: publicGrant,
      });
      await Promise.all([update, aclChange]);
      await vi.runAllTimersAsync();

      expect(writtenOpsByNamespace(createSpy)).toEqual([
        'remove public',
        'upsert group-new',
      ]);
    });

    it('does not upsert a page deleted while the gate was still answering for it', async () => {
      const { dispatcher, firstAdmission } =
        await buildDispatcherWithWaitingAdmit(
          buildMapper({ current: ['public'] }),
        );

      const update = dispatcher.onPageChanged({
        type: 'update',
        page: buildPage({ path: '/p' }),
        revisionId: 'rev-1',
      });
      const deletion = dispatcher.onPageChanged({
        type: 'delete',
        page: buildPage({ path: '/p' }),
      });
      await vi.advanceTimersByTimeAsync(0);
      // A page moved to the trash is still in the DB, at its trash path.
      firstAdmission.resolve({
        kind: 'write',
        pagePath: '/trash/p',
        grantState: publicGrant,
      });
      await Promise.all([update, deletion]);
      await vi.runAllTimersAsync();

      expect(writtenOpsByNamespace(createSpy)).toEqual(['remove public']);
    });

    it('does not upsert at the old path of a page renamed while the gate was still answering for it', async () => {
      const { dispatcher, firstAdmission } =
        await buildDispatcherWithWaitingAdmit(
          buildMapper({ current: ['public'] }),
        );

      const update = dispatcher.onPageChanged({
        type: 'update',
        page: buildPage({ path: '/old' }),
        revisionId: 'rev-1',
      });
      const rename = dispatcher.onPageRenamed({
        page: buildPage({ path: '/new' }),
        oldPath: '/old',
        newPath: '/new',
      });
      await vi.advanceTimersByTimeAsync(0);
      firstAdmission.resolve({
        kind: 'write',
        pagePath: '/old',
        grantState: publicGrant,
      });
      await Promise.all([update, rename]);
      await vi.runAllTimersAsync();

      expect(
        writtenTargets(createSpy).filter((t) => t.startsWith('upsert')),
      ).toEqual(['upsert public /new']);
    });
  });

  describe('an event whose page carries a grant older than the one in the DB', () => {
    it.each([
      ['an update', { type: 'update' } as const],
      [
        'a save that left no namespace by its own grant',
        { type: 'acl-change', previousNamespaces: ['public'] } as const,
      ],
    ])('does not write %s back into a namespace a grant change removed the page from', async (_, event) => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const dispatcher = createVaultDispatcher(buildGrantMapper(), buildGate());
      const stalePage = buildPage({ path: '/p', ...publicGrant });
      const narrowedPage = buildPage({ path: '/p', ...ownerGrant });

      await dispatcher.onPageChanged({
        type: 'acl-change',
        page: narrowedPage,
        revisionId: 'rev-2',
        previousNamespaces: ['public'],
      });
      await dispatcher.onPageChanged({
        ...event,
        page: stalePage,
        revisionId: 'rev-1',
      });
      await vi.runAllTimersAsync();

      expect(
        writtenTargets(createSpy).filter((t) => t.startsWith('upsert')),
      ).toEqual(['upsert only-me /p', 'upsert only-me /p']);
    });

    it('leaves the page only in the namespaces of its final grant when two grant changes are handled in the reverse order of their saves', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const dispatcher = createVaultDispatcher(buildGrantMapper(), buildGate());
      const firstSave = buildPage({ path: '/p', ...publicGrant });
      const secondSave = buildPage({ path: '/p', ...ownerGrant });

      await dispatcher.onPageChanged({
        type: 'acl-change',
        page: secondSave,
        revisionId: 'rev-2',
        previousNamespaces: ['public'],
      });
      await dispatcher.onPageChanged({
        type: 'acl-change',
        page: firstSave,
        revisionId: 'rev-1',
        previousNamespaces: ['only-me'],
      });
      await vi.runAllTimersAsync();

      expect(writtenTargets(createSpy)).toEqual([
        'remove public /p',
        'upsert only-me /p',
        'upsert only-me /p',
      ]);
    });

    it('writes an update at the path and by the grant the gate read, not those the event carried', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const dispatcher = createVaultDispatcher(
        buildGrantMapper(),
        buildGate({ kind: 'write', pagePath: '/b/x', grantState: ownerGrant }),
      );

      await dispatcher.onPageChanged({
        type: 'update',
        page: buildPage({ path: '/a/x', ...publicGrant }),
        revisionId: 'rev-1',
      });
      await vi.runAllTimersAsync();

      expect(writtenTargets(createSpy)).toEqual(['upsert only-me /b/x']);
    });
  });

  describe('a grant change handled after the page moved', () => {
    const aclChange = {
      type: 'acl-change',
      revisionId: 'rev-1',
      previousNamespaces: ['public'],
    } as const;

    it.each([
      ['renamed', '/new/x'],
      ['moved to the trash', '/trash/old/x'],
    ])('removes the page also at the path it had when its grant changed, after it was %s', async (_, pathNow) => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const dispatcher = createVaultDispatcher(
        buildGrantMapper(),
        buildGate({ kind: 'write', pagePath: pathNow, grantState: ownerGrant }),
      );

      await dispatcher.onPageChanged({
        ...aclChange,
        page: buildPage({ path: '/old/x', ...ownerGrant }),
      });
      await vi.runAllTimersAsync();

      expect(writtenTargets(createSpy).sort()).toEqual(
        [
          'remove public /old/x',
          `remove public ${pathNow}`,
          `upsert only-me ${pathNow}`,
        ].sort(),
      );
    });

    it('removes at both sides of a stopped rename that covers only the path the page has now', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const stopped = { fromPath: '/a', toPath: '/b' };
      const gate = buildGate({
        kind: 'write',
        pagePath: '/a/x',
        grantState: ownerGrant,
      });
      gate.renamesInProgress.mockResolvedValue([stopped]);
      const dispatcher = createVaultDispatcher(buildGrantMapper(), gate);

      await dispatcher.onPageChanged({
        ...aclChange,
        page: buildPage({ path: '/x', ...ownerGrant }),
      });
      await vi.runAllTimersAsync();

      expect(writtenTargets(createSpy).sort()).toEqual([
        'remove public /a/x',
        'remove public /b/x',
        'remove public /x',
        'upsert only-me /a/x',
      ]);
    });

    it('removes a page gone from the DB at both sides of the rename over the path it had', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const gate = buildGate({ kind: 'gone' });
      gate.renamesInProgress.mockResolvedValue([
        { fromPath: '/a', toPath: '/b' },
      ]);
      const dispatcher = createVaultDispatcher(buildGrantMapper(), gate);

      await dispatcher.onPageChanged({
        ...aclChange,
        page: buildPage({ path: '/a/x', ...ownerGrant }),
      });
      await vi.runAllTimersAsync();

      expect(writtenTargets(createSpy).sort()).toEqual([
        'remove public /a/x',
        'remove public /b/x',
      ]);
    });
  });

  describe('a folder move while the gate is still answering for a page under it', () => {
    it('writes the update at the moved path', async () => {
      const { dispatcher, firstAdmission } =
        await buildDispatcherWithWaitingAdmit(
          buildMapper({ current: ['public'] }),
        );

      const update = dispatcher.onPageChanged({
        type: 'update',
        page: buildPage({ path: '/a/x' }),
        revisionId: 'rev-1',
      });
      await vi.advanceTimersByTimeAsync(0);
      const folderMove = dispatcher.onBulkOperation({
        type: 'rename-prefix',
        namespaces: ['public'],
        oldPrefix: '/a',
        newPrefix: '/b',
      });
      await vi.advanceTimersByTimeAsync(0);
      firstAdmission.resolve({
        kind: 'write',
        pagePath: '/a/x',
        grantState: publicGrant,
      });
      await Promise.all([update, folderMove]);
      await vi.runAllTimersAsync();

      expect(writtenTargets(createSpy)).toEqual([
        'rename-prefix public /a->/b',
        'upsert public /b/x',
      ]);
    });

    it('removes a page that left a namespace before the folder moves', async () => {
      const { dispatcher, firstAdmission } =
        await buildDispatcherWithWaitingAdmit(
          buildMapper({ current: ['group-new'] }),
        );

      const aclChange = dispatcher.onPageChanged({
        type: 'acl-change',
        page: buildPage({ path: '/a/x' }),
        revisionId: 'rev-1',
        previousNamespaces: ['public'],
      });
      await vi.advanceTimersByTimeAsync(0);
      const folderMove = dispatcher.onBulkOperation({
        type: 'rename-prefix',
        namespaces: ['public'],
        oldPrefix: '/a',
        newPrefix: '/b',
      });
      await vi.advanceTimersByTimeAsync(0);
      firstAdmission.resolve({
        kind: 'write',
        pagePath: '/a/x',
        grantState: publicGrant,
      });
      await Promise.all([aclChange, folderMove]);
      await vi.runAllTimersAsync();

      const written = writtenTargets(createSpy);
      expect(written.indexOf('remove public /a/x')).toBeGreaterThanOrEqual(0);
      expect(written.indexOf('remove public /a/x')).toBeLessThan(
        written.indexOf('rename-prefix public /a->/b'),
      );
    });

    it('removes a deleted page before the folder moves', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const gate = buildGate();
      const lookup = Promise.withResolvers<[]>();
      gate.renamesInProgress.mockReturnValueOnce(lookup.promise);
      const dispatcher = createVaultDispatcher(
        buildMapper({ current: ['public'] }),
        gate,
      );

      const deletion = dispatcher.onPageChanged({
        type: 'delete',
        page: buildPage({ path: '/a/x' }),
      });
      await vi.advanceTimersByTimeAsync(0);
      const folderMove = dispatcher.onBulkOperation({
        type: 'rename-prefix',
        namespaces: ['public'],
        oldPrefix: '/a',
        newPrefix: '/b',
      });
      await vi.advanceTimersByTimeAsync(0);
      lookup.resolve([]);
      await Promise.all([deletion, folderMove]);

      expect(writtenTargets(createSpy)).toEqual([
        'remove public /a/x',
        'rename-prefix public /a->/b',
      ]);
    });
  });

  describe('a rename write for a page whose grant changed after the event read it', () => {
    const ONLY_ME: PageGrantState = {
      grant: PageGrant.GRANT_OWNER,
      grantedGroups: [],
      grantedUsers: [],
    };

    /** The page as the rename read it (public), saved in the DB as only-me since. */
    const publicPageNowOnlyMe = (id: string, path: string) => {
      const page = buildPage({ _id: { toString: () => id }, path });
      savedGrants.set(id, ONLY_ME);
      return page;
    };

    it('relocates the page only into the namespaces of its current grant', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const dispatcher = createVaultDispatcher(
        buildGrantMapper(),
        buildGate(),
        readSavedPages,
      );

      await dispatcher.onPagesRelocated({
        pages: [
          {
            page: publicPageNowOnlyMe('p1', '/a/one'),
            pagePath: '/b/one',
          },
        ],
      });

      expect(writtenOpsByNamespace(createSpy)).toEqual(['bulk-upsert only-me']);
    });

    it('does not relocate a page gone from the DB, and still relocates the others', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const dispatcher = createVaultDispatcher(
        buildGrantMapper(),
        buildGate(),
        readSavedPages,
      );
      const kept = buildPage({ _id: { toString: () => 'p1' }, path: '/a/one' });
      const gone = buildPage({ _id: { toString: () => 'p2' }, path: '/a/two' });
      savedGrants.delete('p2');

      await dispatcher.onPagesRelocated({
        pages: [
          { page: kept, pagePath: '/b/one' },
          { page: gone, pagePath: '/b/two' },
        ],
      });

      expect(createSpy.mock.calls.map((c) => c[0].payload)).toEqual([
        {
          namespace: 'public',
          entries: [{ pageId: 'p1', pagePath: '/b/one', revisionId: 'rev-1' }],
        },
      ]);
    });

    it('removes the old path where the page was and where it is now, and upserts only where it is now', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const dispatcher = createVaultDispatcher(
        buildGrantMapper(),
        buildGate(),
        readSavedPages,
      );

      await dispatcher.onPageRenamed({
        page: publicPageNowOnlyMe('p1', '/new'),
        oldPath: '/old',
        newPath: '/new',
      });

      expect(writtenTargets(createSpy).sort()).toEqual([
        'remove only-me /old',
        'remove public /old',
        'upsert only-me /new',
      ]);
    });

    it('removes the old path of a renamed page gone from the DB, and upserts nothing', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const dispatcher = createVaultDispatcher(
        buildGrantMapper(),
        buildGate(),
        readSavedPages,
      );
      const page = buildPage({ path: '/new' });
      savedGrants.clear();

      await dispatcher.onPageRenamed({
        page,
        oldPath: '/old',
        newPath: '/new',
      });

      expect(writtenTargets(createSpy)).toEqual(['remove public /old']);
    });

    it('upserts nothing when the current grant cannot be read, and still removes the old path', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const dispatcher = createVaultDispatcher(
        buildGrantMapper(),
        buildGate(),
        vi.fn<ReadCurrentPageStates>().mockRejectedValue(new Error('db down')),
      );

      await dispatcher.onPagesRelocated({
        pages: [
          {
            page: buildPage({ _id: { toString: () => 'p1' }, path: '/a/one' }),
            pagePath: '/b/one',
          },
        ],
      });
      await dispatcher.onPageRenamed({
        page: buildPage({ _id: { toString: () => 'p2' }, path: '/new' }),
        oldPath: '/old',
        newPath: '/new',
      });

      expect(writtenTargets(createSpy)).toEqual(['remove public /old']);
    });
  });

  describe('a relocation and a grant change for the same page', () => {
    it('writes a grant change that arrives while a relocation reads the page after the relocation', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const readPages = vi.fn<ReadCurrentPageStates>(readSavedPages);
      const relocationRead =
        Promise.withResolvers<ReadonlyMap<string, CurrentPageState>>();
      readPages.mockReturnValueOnce(relocationRead.promise);
      const dispatcher = createVaultDispatcher(
        buildGrantMapper(),
        buildGate(),
        readPages,
      );
      const page = buildPage({ path: '/b/one' });
      const grantReadByTheRelocation = await readSavedPages([
        page._id.toString(),
      ]);

      const relocation = dispatcher.onPagesRelocated({
        pages: [{ page, pagePath: '/b/one' }],
      });
      await vi.advanceTimersByTimeAsync(0);
      const aclChange = dispatcher.onPageChanged({
        type: 'acl-change',
        page: buildPage({ path: '/b/one', grant: PageGrant.GRANT_OWNER }),
        revisionId: 'rev-1',
        previousNamespaces: ['public'],
      });
      await vi.advanceTimersByTimeAsync(0);
      relocationRead.resolve(grantReadByTheRelocation);
      await Promise.all([relocation, aclChange]);

      expect(writtenOpsByNamespace(createSpy)).toEqual([
        'bulk-upsert public',
        'remove public',
        'upsert only-me',
      ]);
    });

    it('relocates a page after a grant change still being handled for it', async () => {
      const relocation = {
        page: buildPage({ path: '/a/one' }),
        pagePath: '/b/one',
      };
      const { dispatcher, firstAdmission } =
        await buildDispatcherWithWaitingAdmit(buildGrantMapper());

      const aclChange = dispatcher.onPageChanged({
        type: 'acl-change',
        page: buildPage({ path: '/b/one', grant: PageGrant.GRANT_OWNER }),
        revisionId: 'rev-1',
        previousNamespaces: ['public'],
      });
      await vi.advanceTimersByTimeAsync(0);
      const relocated = dispatcher.onPagesRelocated({ pages: [relocation] });
      await vi.advanceTimersByTimeAsync(0);
      firstAdmission.resolve({
        kind: 'write',
        pagePath: '/b/one',
        grantState: ownerGrant,
      });
      await Promise.all([aclChange, relocated]);

      expect(writtenOpsByNamespace(createSpy)).toEqual([
        'remove public',
        'upsert only-me',
        'bulk-upsert only-me',
      ]);
    });

    it('writes batches that share a page in the order they arrived, without holding back other batches', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const readPages = vi.fn<ReadCurrentPageStates>(readSavedPages);
      const firstRead =
        Promise.withResolvers<ReadonlyMap<string, CurrentPageState>>();
      readPages.mockReturnValueOnce(firstRead.promise);
      const dispatcher = createVaultDispatcher(
        buildGrantMapper(),
        buildGate(),
        readPages,
      );
      const relocated = (...ids: string[]) => ({
        pages: ids.map((id) => ({
          page: buildPage({ _id: { toString: () => id }, path: `/a/${id}` }),
          pagePath: `/b/${id}`,
        })),
      });

      const first = dispatcher.onPagesRelocated(relocated('p1', 'p2'));
      const second = dispatcher.onPagesRelocated(relocated('p2', 'p3'));
      const listingAPageTwice = dispatcher.onPagesRelocated(
        relocated('p4', 'p4'),
      );
      await vi.advanceTimersByTimeAsync(0);
      firstRead.resolve(await readSavedPages(['p1', 'p2']));
      await Promise.all([first, second, listingAPageTwice]);

      expect(
        createSpy.mock.calls.map((c) =>
          c[0].payload.entries.map((e: { pageId: string }) => e.pageId),
        ),
      ).toEqual([
        ['p4', 'p4'],
        ['p1', 'p2'],
        ['p2', 'p3'],
      ]);
    });
  });

  describe('an event for a page that failed', () => {
    it('does not stop a later event for the same page from being written', async () => {
      const { createVaultDispatcher } = await import('./vault-dispatcher');
      const mapper = buildMapper({ current: ['public'] });
      mapper.computePageNamespaces.mockImplementationOnce(() => {
        throw new Error('mapper failed');
      });
      const dispatcher = createVaultDispatcher(
        mapper,
        buildGate(),
        readSavedPages,
      );

      const failing = dispatcher.onPageChanged({
        type: 'delete',
        page: buildPage({ path: '/p' }),
      });
      const later = dispatcher.onPageChanged({
        type: 'delete',
        page: buildPage({ path: '/p' }),
      });

      await expect(failing).rejects.toThrow('mapper failed');
      await expect(later).resolves.toBeUndefined();
      expect(writtenTargets(createSpy)).toEqual(['remove public /p']);
    });
  });
});
