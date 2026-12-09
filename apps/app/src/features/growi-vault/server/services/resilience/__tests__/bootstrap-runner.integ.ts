import { PageGrant } from '@growi/core';
import mongoose, { Types } from 'mongoose';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { getInstance } from '^/test/setup/crowi';

import { VaultInstruction } from '~/features/growi-vault/server/models/vault-instruction';
import { VaultSyncState } from '~/features/growi-vault/server/models/vault-sync-state';
import { createRenameGate } from '~/features/growi-vault/server/services/rename-gate';
import type { PageDocument, PageModel } from '~/server/models/page';

import {
  type BootstrapRunnerDeps,
  createBootstrapRunner,
} from '../bootstrap-runner';

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const P = `/bootstrap-runner-integ-${WORKER_ID}`;

// Later than any page other tests create, so these pages hold the highest _ids.
const FUTURE_SECONDS = Math.floor(Date.now() / 1000) + 10 * 365 * 24 * 3600;
const futureId = (offset: number): Types.ObjectId =>
  Types.ObjectId.createFromTime(FUTURE_SECONDS + offset);

let Page: PageModel;

const insertPage = async (id: Types.ObjectId, path: string): Promise<void> => {
  await Page.collection.insertOne({
    _id: id,
    path,
    grant: PageGrant.GRANT_PUBLIC,
    grantedGroups: [],
    grantedUsers: [],
    revision: new Types.ObjectId(),
  });
};

/** Stands in for vault-manager: every instruction is processed as soon as it is written. */
const processedOnWrite: BootstrapRunnerDeps['vaultInstruction'] = {
  create: ((doc: object) =>
    VaultInstruction.create({
      ...doc,
      processedAt: new Date(),
    })) as BootstrapRunnerDeps['vaultInstruction']['create'],
  findOne: VaultInstruction.findOne.bind(VaultInstruction),
};

/** Stands in for a vault-manager that gives up on every instruction. */
const abandonedOnWrite: BootstrapRunnerDeps['vaultInstruction'] = {
  create: ((doc: object) =>
    VaultInstruction.create({
      ...doc,
      abandonedAt: new Date(),
    })) as BootstrapRunnerDeps['vaultInstruction']['create'],
  findOne: VaultInstruction.findOne.bind(VaultInstruction),
};

const writtenPageIds = async (): Promise<string[]> => {
  const instructions = await VaultInstruction.find({ op: 'bulk-upsert' })
    .lean()
    .exec();
  return instructions.flatMap(
    (instruction) =>
      instruction.payload.entries?.map((entry) => entry.pageId) ?? [],
  );
};

/**
 * The real Page model, as vault-bootstrapper.ts passes it (the same cast: a
 * stored page's revision is optional in PageDocument). `afterSnapshot` runs
 * right after the highest _id is read.
 */
const pagesCollection = (
  afterSnapshot: () => Promise<void> = async () => {},
): BootstrapRunnerDeps['pageModel'] =>
  ({
    estimatedDocumentCount: () => Page.estimatedDocumentCount().exec(),
    find: (query, projection, options) =>
      Page.find(query as never, projection, options),
    findOne: async (query, projection, options) => {
      const snapshot = await Page.findOne(
        query as never,
        projection,
        options,
      ).exec();
      await afterSnapshot();
      return snapshot;
    },
  }) as BootstrapRunnerDeps['pageModel'];

const runBootstrap = async (
  pageModel: BootstrapRunnerDeps['pageModel'],
  vaultInstruction: BootstrapRunnerDeps['vaultInstruction'] = processedOnWrite,
): Promise<void> => {
  const runner = createBootstrapRunner({
    vaultSyncState: VaultSyncState,
    vaultInstruction,
    pageModel,
    namespaceMapper: {
      computePageNamespaces: () => ({ current: ['public'], previous: [] }),
    },
    renameGate: createRenameGate(),
    retryConfig: { maxAttempts: 3, baseBackoffMs: 0, maxBackoffMs: 0 },
    heartbeatIntervalMs: 60_000,
    heartbeatStaleMs: 120_000,
    getBootstrapOnStartEnv: () => 'true',
  });
  await runner.bootstrap({ triggerSource: 'env-true' });
};

const bootstrapResult = async () =>
  VaultSyncState.findOne({ _id: 'singleton' }).lean().exec();

beforeAll(async () => {
  await getInstance();
  Page = mongoose.model<PageDocument, PageModel>('Page');
});

afterEach(async () => {
  await Page.deleteMany({ path: new RegExp(`^${P}(/|$)`) });
  await mongoose.connection.collection('vault_sync_state').deleteMany({});
  await mongoose.connection.collection('vault_instructions').deleteMany({});
});

describe('BootstrapRunner against a real pages collection', () => {
  it('completes and writes every page when the collection does not store pages in _id order', async () => {
    // Inserted highest _id first, so the collection returns them in reverse _id order.
    const higherId = futureId(2);
    const lowerId = futureId(1);
    await insertPage(higherId, `${P}/higher`);
    await insertPage(lowerId, `${P}/lower`);

    await runBootstrap(pagesCollection());

    const result = await bootstrapResult();
    expect(result?.bootstrapLastError ?? null).toBeNull();
    expect(result?.bootstrapState).toBe('done');
    expect(await writtenPageIds()).toEqual(
      expect.arrayContaining([higherId.toString(), lowerId.toString()]),
    );
  });

  it('completes when a page is created after the bootstrap took its snapshot', async () => {
    const existingId = futureId(1);
    await insertPage(existingId, `${P}/existing`);

    const createdId = futureId(2);

    await runBootstrap(
      pagesCollection(() =>
        insertPage(createdId, `${P}/created-during-bootstrap`),
      ),
    );

    const result = await bootstrapResult();
    expect(result?.bootstrapLastError ?? null).toBeNull();
    expect(result?.bootstrapState).toBe('done');
    const written = await writtenPageIds();
    expect(written).toContain(existingId.toString());
    // Left to the incremental sync.
    expect(written).not.toContain(createdId.toString());
  });

  it('writes every page again when it retries after the check of the read pages failed', async () => {
    const ids = [futureId(1), futureId(2)];
    for (const [index, id] of ids.entries()) {
      // biome-ignore lint/performance/noAwaitInLoops: pages are set up one by one
      await insertPage(id, `${P}/page-${index}`);
    }
    await runBootstrap(pagesCollection(), abandonedOnWrite);
    expect((await bootstrapResult())?.bootstrapState).toBe('failed');
    await mongoose.connection.collection('vault_instructions').deleteMany({});

    await runBootstrap(pagesCollection());

    const result = await bootstrapResult();
    expect(result?.bootstrapState).toBe('done');
    expect(await writtenPageIds()).toEqual(
      expect.arrayContaining(ids.map(String)),
    );
  });
});
