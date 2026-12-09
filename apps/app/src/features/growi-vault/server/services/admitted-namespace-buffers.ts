import type { RenameGate } from './rename-gate';
import type {
  PageGrantState,
  VaultNamespaceMapper,
} from './vault-namespace-mapper';

/** One page of a bulk-upsert instruction. */
export interface BufferedPage {
  readonly pageId: string;
  readonly pagePath: string;
  readonly revisionId: string;
}

export interface AdmittedNamespaceBuffersDeps {
  readonly renameGate: Pick<RenameGate, 'admitMany'>;
  readonly namespaceMapper: Pick<VaultNamespaceMapper, 'computePageNamespaces'>;
  /**
   * Max pages a namespace buffers before it is written, and per instruction.
   * A value that is not a number of at least 1 is treated as 1.
   */
  readonly chunkSize: number;
  /** Inserts one bulk-upsert instruction. */
  readonly insert: (
    namespace: string,
    entries: ReadonlyArray<BufferedPage>,
  ) => Promise<void>;
}

/**
 * Per-namespace buffers of the pages a sweep reads (the reconcile, the bootstrap).
 * A namespace's pages are written as one instruction per chunk, so each
 * namespace gets one commit per chunk however its pages are spread. Which
 * pages are written, at which path and into which namespaces is decided by
 * the rename gate right before each namespace is written, from the path and
 * grant it reads then (growi-vault-gateway Req 4.29), not from the grant the
 * page was read with.
 */
export interface AdmittedNamespaceBuffers {
  /** Buffers the page in the namespaces of the grant it was read with, writing those that fill up. */
  add(page: BufferedPage, readGrant: PageGrantState): Promise<void>;
  /** Writes every buffered page, including those a grant change moved to another namespace. */
  flushAll(): Promise<void>;
  /** True when no page is left to write. */
  isEmpty(): boolean;
}

interface BufferedEntry {
  readonly page: BufferedPage;
  /** Namespaces the page is, or was, buffered in during this sweep. */
  readonly knownNamespaces: Set<string>;
}

export const createAdmittedNamespaceBuffers = ({
  renameGate,
  namespaceMapper,
  chunkSize: requestedChunkSize,
  insert,
}: AdmittedNamespaceBuffersDeps): AdmittedNamespaceBuffers => {
  // The size can come from an environment variable. Below 1 (or NaN), the
  // chunk loop in flush would never advance, or would write empty instructions.
  const chunkSize = Math.max(1, Math.floor(requestedChunkSize) || 1);
  const buffers = new Map<string, Map<string, BufferedEntry>>();

  /** Buffers the entry in the namespace and returns how many pages it holds. */
  const put = (namespace: string, entry: BufferedEntry): number => {
    const buffer = buffers.get(namespace) ?? new Map<string, BufferedEntry>();
    buffer.set(entry.page.pageId, entry);
    buffers.set(namespace, buffer);
    return buffer.size;
  };

  const flush = async (namespace: string): Promise<void> => {
    const buffer = buffers.get(namespace);
    buffers.delete(namespace);
    if (buffer == null || buffer.size === 0) {
      return;
    }
    const entries = [...buffer.values()];
    const admissions = await renameGate.admitMany(
      entries.map(({ page }) => ({ id: page.pageId, path: page.pagePath })),
    );

    const pagesToWrite: BufferedPage[] = [];
    const filledNamespaces = new Set<string>();
    for (const entry of entries) {
      const admission = admissions.get(entry.page.pageId);
      // A held page is written when its rename finishes; a gone one never.
      if (admission?.kind !== 'write') {
        continue;
      }
      const { current } = namespaceMapper.computePageNamespaces(
        admission.grantState,
      );
      if (current.includes(namespace)) {
        pagesToWrite.push({ ...entry.page, pagePath: admission.pagePath });
      }
      // A namespace the page was not buffered in joined it since it was read.
      // Each is added once per page, so re-buffering ends.
      for (const joined of current) {
        if (entry.knownNamespaces.has(joined)) {
          continue;
        }
        entry.knownNamespaces.add(joined);
        if (put(joined, entry) >= chunkSize) {
          filledNamespaces.add(joined);
        }
      }
    }

    for (let start = 0; start < pagesToWrite.length; start += chunkSize) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential inserts preserve instruction order
      await insert(namespace, pagesToWrite.slice(start, start + chunkSize));
    }
    for (const filled of filledNamespaces) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential inserts preserve instruction order
      await flush(filled);
    }
  };

  return {
    async add(page, readGrant) {
      const { current } = namespaceMapper.computePageNamespaces(readGrant);
      const entry: BufferedEntry = { page, knownNamespaces: new Set(current) };
      for (const namespace of current) {
        if (put(namespace, entry) >= chunkSize) {
          // biome-ignore lint/performance/noAwaitInLoops: sequential inserts preserve instruction order
          await flush(namespace);
        }
      }
    },

    async flushAll() {
      // Writing one namespace can buffer pages in another already written.
      for (
        let next = buffers.keys().next();
        !next.done;
        next = buffers.keys().next()
      ) {
        // biome-ignore lint/performance/noAwaitInLoops: sequential inserts preserve instruction order
        await flush(next.value);
      }
    },

    isEmpty() {
      return buffers.size === 0;
    },
  };
};
