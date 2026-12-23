/**
 * processInstruction with the real VaultNamespaceBuilder, a real bare
 * repository and a real MongoDB: what happens when vault_namespace_state
 * cannot be written after an instruction has already moved the namespace ref.
 *
 * This worker's in-process server is stopped while each test runs, otherwise
 * its change stream would pick up and apply the seeded instructions.
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 */

import mongoose from 'mongoose';
import { describe, expect, it, vi } from 'vitest';

import { VaultNamespaceStateModel } from '../models/vault-namespace-state.js';
import {
  type InstructionOutcome,
  processInstruction,
} from '../services/vault-instruction-processor.js';
import { readRef } from '../services/vault-repo-storage.js';
import {
  issueInstruction,
  readFileAtHead,
  revisionFixtures,
} from './setup/instruction-integ-helpers.js';
import { withServerStopped } from './setup/with-server-stopped.js';

const noWait = (): Promise<void> => Promise.resolve();

const REVISION_BODY_PREFIX = 'real-builder body of ';
const { insertRevision, deleteOwnRevisions } =
  revisionFixtures(REVISION_BODY_PREFIX);

function nsRef(namespace: string): string {
  return `refs/namespaces/${namespace}/refs/heads/main`;
}

async function issueAndProcess(
  op: string,
  payload: Record<string, unknown>,
): Promise<InstructionOutcome> {
  const _id = await issueInstruction(op, payload);
  return processInstruction(_id.toHexString(), {
    signal: new AbortController().signal,
    sleep: noWait,
  });
}

async function upsertPage(
  namespace: string,
  pagePath: string,
): Promise<InstructionOutcome> {
  return issueAndProcess('upsert', {
    namespace,
    pageId: new mongoose.Types.ObjectId().toHexString(),
    pagePath,
    revisionId: await insertRevision(pagePath),
  });
}

async function headOf(namespace: string): Promise<string> {
  const head = await readRef(nsRef(namespace));
  if (head == null) {
    throw new Error(`namespace ${namespace} has no commit`);
  }
  return head;
}

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'processInstruction with the real namespace builder',
  () => {
    it('nests a directory renamed under itself exactly once when the state write fails after the ref moved', async () => {
      await withServerStopped(
        async () => {
          const namespace = `ns-rename-${new mongoose.Types.ObjectId().toHexString()}`;
          expect(await upsertPage(namespace, '/a/x')).toBe('processed');
          expect(await upsertPage(namespace, '/a/sub/y')).toBe('processed');
          const stateWrites = vi
            .spyOn(VaultNamespaceStateModel, 'upsertNamespace')
            .mockRejectedValueOnce(new Error('state store unavailable'));

          try {
            const outcome = await issueAndProcess('rename-prefix', {
              namespace,
              oldPrefix: '/a',
              newPrefix: '/a/b',
            });

            expect(outcome).toBe('processed');
            expect(await readFileAtHead(namespace, 'a/b/b/x.md')).toBeNull();
            expect(await readFileAtHead(namespace, 'a/b/x.md')).toBe(
              `${REVISION_BODY_PREFIX}/a/x`,
            );
            expect(await readFileAtHead(namespace, 'a/b/sub/y.md')).toBe(
              `${REVISION_BODY_PREFIX}/a/sub/y`,
            );
            expect(await readFileAtHead(namespace, 'a/x.md')).toBeNull();
            const state =
              await VaultNamespaceStateModel.findByNamespace(namespace);
            expect(state?.commitOid).toBe(await headOf(namespace));
          } finally {
            stateWrites.mockRestore();
          }
        },
        { cleanup: deleteOwnRevisions },
      );
    });

    it('keeps the namespace readable after writing a page under a directory named .git', async () => {
      await withServerStopped(
        async () => {
          const namespace = `ns-dotgit-${new mongoose.Types.ObjectId().toHexString()}`;

          expect(await upsertPage(namespace, '/.git/hooks')).toBe('processed');
          expect(await upsertPage(namespace, '/after')).toBe('processed');

          expect(await readFileAtHead(namespace, '_.git/hooks.md')).toBe(
            `${REVISION_BODY_PREFIX}/.git/hooks`,
          );
          expect(await readFileAtHead(namespace, 'after.md')).toBe(
            `${REVISION_BODY_PREFIX}/after`,
          );
        },
        { cleanup: deleteOwnRevisions },
      );
    });
  },
);
