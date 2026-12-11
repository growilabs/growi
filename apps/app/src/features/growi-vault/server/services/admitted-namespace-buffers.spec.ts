import { PageGrant } from '@growi/core';
import { mock } from 'vitest-mock-extended';

import {
  type BufferedPage,
  createAdmittedNamespaceBuffers,
} from './admitted-namespace-buffers';
import type { Admission, RenameGate } from './rename-gate';
import type {
  PageGrantState,
  VaultNamespaceMapper,
} from './vault-namespace-mapper';

const publicGrant: PageGrantState = {
  grant: PageGrant.GRANT_PUBLIC,
  grantedGroups: [],
  grantedUsers: [],
};

const onlyMeGrant: PageGrantState = {
  grant: PageGrant.GRANT_OWNER,
  grantedGroups: [],
  grantedUsers: ['u1'],
};

const pageOf = (id: string): BufferedPage => ({
  pageId: id,
  pagePath: `/${id}`,
  revisionId: `rev-${id}`,
});

/** A mapper whose namespaces follow the grant it is given. */
const grantMapper = (): VaultNamespaceMapper => {
  const mapper = mock<VaultNamespaceMapper>();
  mapper.computePageNamespaces.mockImplementation((page) => ({
    current:
      page.grant === PageGrant.GRANT_OWNER ? ['user-u1-only-me'] : ['public'],
  }));
  return mapper;
};

/** A gate that admits every page at its path, by the grant `grantNow` gives when asked. */
const gateReading = (grantNow: (pageId: string) => PageGrantState) => {
  const gate = mock<RenameGate>();
  gate.admitMany.mockImplementation(async (candidates) => {
    return new Map<string, Admission>(
      candidates.map(({ id, path }) => [
        id,
        { kind: 'write', pagePath: path, grantState: grantNow(id) },
      ]),
    );
  });
  return gate;
};

const setUp = (
  grantNow: (pageId: string) => PageGrantState,
  chunkSize: number,
) => {
  const inserted: { namespace: string; pageIds: string[] }[] = [];
  const buffers = createAdmittedNamespaceBuffers({
    renameGate: gateReading(grantNow),
    namespaceMapper: grantMapper(),
    chunkSize,
    insert: async (namespace, entries) => {
      inserted.push({ namespace, pageIds: entries.map((e) => e.pageId) });
    },
  });
  return { buffers, inserted };
};

describe('createAdmittedNamespaceBuffers', () => {
  it('writes a page into the namespace its grant moved it to, even when that namespace was already written', async () => {
    const grants = new Map<string, PageGrantState>([
      ['mine-1', onlyMeGrant],
      ['mine-2', onlyMeGrant],
    ]);
    const { buffers, inserted } = setUp(
      (id) => grants.get(id) ?? publicGrant,
      2,
    );

    await buffers.add(pageOf('moved'), publicGrant);
    // Fills and writes the only-me namespace.
    await buffers.add(pageOf('mine-1'), onlyMeGrant);
    await buffers.add(pageOf('mine-2'), onlyMeGrant);
    // Read as public; narrowed to only-me before it is written.
    grants.set('moved', onlyMeGrant);
    await buffers.flushAll();

    expect(inserted).toEqual([
      { namespace: 'user-u1-only-me', pageIds: ['mine-1', 'mine-2'] },
      { namespace: 'user-u1-only-me', pageIds: ['moved'] },
    ]);
    expect(buffers.isEmpty()).toBe(true);
  });

  it('writes a namespace that pages moved into fills up, in chunks', async () => {
    const grants = new Map<string, PageGrantState>([['mine', onlyMeGrant]]);
    const { buffers, inserted } = setUp(
      (id) => grants.get(id) ?? publicGrant,
      2,
    );

    await buffers.add(pageOf('mine'), onlyMeGrant);
    await buffers.add(pageOf('moved-1'), publicGrant);
    // Both narrowed to only-me before the public namespace fills and is written.
    grants.set('moved-1', onlyMeGrant);
    grants.set('moved-2', onlyMeGrant);
    await buffers.add(pageOf('moved-2'), publicGrant);

    expect(inserted).toEqual([
      { namespace: 'user-u1-only-me', pageIds: ['mine', 'moved-1'] },
      { namespace: 'user-u1-only-me', pageIds: ['moved-2'] },
    ]);
    await buffers.flushAll();
    expect(inserted).toHaveLength(2);
  });

  it('does not write a page into the namespace it left after it was read', async () => {
    const { buffers, inserted } = setUp(() => onlyMeGrant, 10);

    await buffers.add(pageOf('p1'), publicGrant);
    await buffers.flushAll();

    expect(inserted).toEqual([
      { namespace: 'user-u1-only-me', pageIds: ['p1'] },
    ]);
  });

  it('writes the pages of a namespace together however they are spread among the read pages', async () => {
    const grantRead = (id: string) =>
      id.startsWith('mine') ? onlyMeGrant : publicGrant;
    const { buffers, inserted } = setUp(grantRead, 3);

    for (const id of ['mine-1', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'mine-2']) {
      // biome-ignore lint/performance/noAwaitInLoops: pages are read one by one
      await buffers.add(pageOf(id), grantRead(id));
    }
    await buffers.flushAll();

    expect(
      inserted.filter(({ namespace }) => namespace === 'user-u1-only-me'),
    ).toEqual([
      { namespace: 'user-u1-only-me', pageIds: ['mine-1', 'mine-2'] },
    ]);
  });

  it.each([
    0,
    -1,
    Number.NaN,
  ])('writes each page once when the chunk size is %s', async (chunkSize) => {
    const inserted: string[][] = [];
    const buffers = createAdmittedNamespaceBuffers({
      renameGate: gateReading(() => publicGrant),
      namespaceMapper: grantMapper(),
      chunkSize,
      insert: async (_namespace, entries) => {
        // Fails here, instead of never returning, if the chunk loop stops advancing.
        if (inserted.length >= 2) {
          throw new Error('inserted more instructions than there are pages');
        }
        inserted.push(entries.map((entry) => entry.pageId));
      },
    });

    await buffers.add(pageOf('p1'), publicGrant);
    await buffers.add(pageOf('p2'), publicGrant);
    await buffers.flushAll();

    expect(inserted).toEqual([['p1'], ['p2']]);
  });
});
