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

import fs from 'node:fs';
import git from 'isomorphic-git';
import mongoose from 'mongoose';
import { describe, expect, it, vi } from 'vitest';

import { RevisionModel } from '../models/revision.js';
import { VaultInstructionModel } from '../models/vault-instruction.js';
import { VaultNamespaceStateModel } from '../models/vault-namespace-state.js';
import {
  type InstructionOutcome,
  processInstruction,
} from '../services/vault-instruction-processor.js';
import { getRepoPath, readRef } from '../services/vault-repo-storage.js';
import { restartIntegServer } from './setup/integ-server.js';

const noWait = (): Promise<void> => Promise.resolve();

// Marks the revisions this file inserts, so cleanup leaves other files' data alone.
const REVISION_BODY_PREFIX = 'real-builder body of ';

function nsRef(namespace: string): string {
  return `refs/namespaces/${namespace}/refs/heads/main`;
}

async function issueAndProcess(
  op: string,
  payload: Record<string, unknown>,
): Promise<InstructionOutcome> {
  const _id = new mongoose.Types.ObjectId();
  await VaultInstructionModel.collection.insertOne({
    _id,
    op,
    payload,
    issuedAt: new Date(),
    processedAt: null,
    abandonedAt: null,
    attempts: 0,
    lastError: null,
  });
  return processInstruction(_id.toHexString(), {
    signal: new AbortController().signal,
    sleep: noWait,
  });
}

async function upsertPage(
  namespace: string,
  pagePath: string,
): Promise<InstructionOutcome> {
  const revisionId = new mongoose.Types.ObjectId();
  await RevisionModel.collection.insertOne({
    _id: revisionId,
    body: `${REVISION_BODY_PREFIX}${pagePath}`,
  });
  return issueAndProcess('upsert', {
    namespace,
    pageId: new mongoose.Types.ObjectId().toHexString(),
    pagePath,
    revisionId: revisionId.toHexString(),
  });
}

async function headOf(namespace: string): Promise<string> {
  const head = await readRef(nsRef(namespace));
  if (head == null) {
    throw new Error(`namespace ${namespace} has no commit`);
  }
  return head;
}

/** Returns the file's content at the namespace HEAD, or null when absent. */
async function readFileAtHead(
  namespace: string,
  filepath: string,
): Promise<string | null> {
  try {
    const { blob } = await git.readBlob({
      fs,
      gitdir: getRepoPath(),
      oid: await headOf(namespace),
      filepath,
    });
    return Buffer.from(blob).toString('utf8');
  } catch {
    return null;
  }
}

async function withServerStopped(scenario: () => Promise<void>): Promise<void> {
  let failure: unknown;
  await restartIntegServer(async () => {
    await mongoose.connect(process.env.MONGO_URI as string);
    try {
      await VaultInstructionModel.deleteMany({});
      await scenario();
    } catch (error) {
      failure = error;
    } finally {
      await VaultInstructionModel.deleteMany({});
      await RevisionModel.collection.deleteMany({
        body: { $regex: `^${REVISION_BODY_PREFIX}` },
      });
      await mongoose.disconnect();
    }
  });
  if (failure != null) {
    throw failure;
  }
}

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'processInstruction with the real namespace builder',
  () => {
    it('nests a directory renamed under itself exactly once when the state write fails after the ref moved', async () => {
      await withServerStopped(async () => {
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
      });
    });
  },
);
