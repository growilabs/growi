/**
 * End-to-end git clone contract test for the GROWI Vault gateway.
 *
 * The fixture is provisioned once per run by `test/setup/vault-e2e/index.ts`,
 * which spawns vault-manager, mounts the gateway router on an Express server,
 * and seeds two users + the pages declared in `fixture-contract.ts`.
 *
 * The assertions below intentionally encode observable contracts only:
 *  - HTTP status codes returned by the gateway
 *  - Exact file contents at deterministic mapped paths
 *  - Presence / absence of files based on ACL
 *
 * They do NOT assert on:
 *  - "any markdown file exists" (fixture-dependent generic check)
 *  - Filenames the implementation never produces (e.g. 'root.md')
 */

import type { EventEmitter } from 'node:events';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { PageGrant } from '@growi/core';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getVaultE2eHandle } from '../../../../test/setup/vault-e2e';
import { VAULT_E2E_CONFIG, VAULT_E2E_PAGES } from './fixture-contract';
import {
  cloneAuthenticated,
  db,
  emitAndWaitUntilPlaced,
  listFiles,
} from './vault-e2e-helpers';

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe('GROWI Vault — clone E2E contract', () => {
  const tmpDirs: string[] = [];
  let pageEvent: EventEmitter;

  beforeAll(() => {
    pageEvent = getVaultE2eHandle().pageEvent;
  });

  afterAll(async () => {
    await Promise.all(
      tmpDirs.map((d) => rm(d, { recursive: true, force: true })),
    );
  });

  // ----------------------------------------------------------------------
  // Contract: a clone with the admin PAT returns exactly the bodies the
  // fixture seeded for every accessible page.
  //
  // This catches:
  //   - Body corruption (truncation, encoding loss) in the blob pipeline.
  //   - Path-mapping regressions (file at the wrong location).
  //   - Bootstrap failures that leave the namespace tree incomplete.
  // ----------------------------------------------------------------------
  it('admin clone yields exact bodies for every fixture page', async () => {
    const dir = await cloneAuthenticated(VAULT_E2E_CONFIG.admin.pat);
    tmpDirs.push(dir);

    const files = new Set(await listFiles(dir));
    const pages = Object.values(VAULT_E2E_PAGES);

    for (const page of pages) {
      expect(
        files.has(page.mappedFile),
        `expected mapped file ${page.mappedFile} for page ${page.path}`,
      ).toBe(true);
    }

    const bodies = await Promise.all(
      pages.map((p) => readFile(join(dir, p.mappedFile), 'utf-8')),
    );
    pages.forEach((page, i) => {
      expect(bodies[i]).toBe(page.body);
    });
  });

  // ----------------------------------------------------------------------
  // Contract: the member user (no special grant on adminOnly) sees public
  // pages but NOT the GRANT_OWNER admin-only page.
  //
  // This is the headline security contract for ACL isolation in clones.
  // ----------------------------------------------------------------------
  it('member clone includes public pages and excludes admin-only page', async () => {
    const dir = await cloneAuthenticated(VAULT_E2E_CONFIG.member.pat);
    tmpDirs.push(dir);

    const files = new Set(await listFiles(dir));
    expect(files.has(VAULT_E2E_PAGES.publicRoot.mappedFile)).toBe(true);
    expect(files.has(VAULT_E2E_PAGES.publicDeep.mappedFile)).toBe(true);
    expect(files.has(VAULT_E2E_PAGES.adminOnly.mappedFile)).toBe(false);
  });

  type SeededPage = {
    readonly _id: mongoose.Types.ObjectId;
    readonly revision: mongoose.Types.ObjectId;
    readonly path: string;
    readonly body: string;
  };

  const mappedFile = (path: string): string => `${path.slice(1)}.md`;

  const idsOf = (pages: readonly SeededPage[]): string[] =>
    pages.map((page) => page._id.toString());

  /** Saves public pages and waits until the Vault has placed them. */
  const seedPublicPages = async (
    paths: readonly string[],
  ): Promise<SeededPage[]> => {
    const pages = paths.map((path) => ({
      _id: new mongoose.Types.ObjectId(),
      revision: new mongoose.Types.ObjectId(),
      path,
      body: `# ${path}\n`,
    }));
    await db()
      .collection('revisions')
      .insertMany(
        pages.map((p) => ({ _id: p.revision, body: p.body, pageId: p._id })),
      );
    await db()
      .collection('pages')
      .insertMany(
        pages.map(({ body: _body, ...page }) => ({
          ...page,
          grant: PageGrant.GRANT_PUBLIC,
          grantedGroups: [],
          grantedUsers: [],
          status: 'published',
        })),
      );
    await emitAndWaitUntilPlaced(() => {
      for (const page of pages) pageEvent.emit('create', page, null);
    }, idsOf(pages));
    return pages;
  };

  /** Moves the pages in the DB, then announces them as one batch, as PageService does. */
  const moveBatch = async (
    pages: readonly SeededPage[],
    fromPath: string,
    toPath: string,
  ): Promise<void> => {
    await db()
      .collection('pages')
      .bulkWrite(
        pages.map((page) => ({
          updateOne: {
            filter: { _id: page._id },
            update: {
              $set: { path: `${toPath}${page.path.slice(fromPath.length)}` },
            },
          },
        })),
      );
    await emitAndWaitUntilPlaced(
      () => pageEvent.emit('updateMany', pages, null),
      idsOf(pages),
    );
  };

  const adminClone = async (): Promise<{
    files: string[];
    read: (file: string) => Promise<string>;
  }> => {
    const dir = await cloneAuthenticated(VAULT_E2E_CONFIG.admin.pat);
    tmpDirs.push(dir);
    return {
      files: await listFiles(dir),
      read: (file) => readFile(join(dir, file), 'utf-8'),
    };
  };

  // ----------------------------------------------------------------------
  // Contract: a single-page rename relocates the page's file — the OLD
  // mapped file disappears and the NEW mapped file appears in the clone,
  // with the body unchanged.
  // ----------------------------------------------------------------------
  it('single-page rename removes the old file and adds the new file in the clone', async () => {
    const oldPath = '/vault-e2e-rename/before';
    const newPath = '/vault-e2e-rename/after';
    const [page] = await seedPublicPages([oldPath]);

    // The old file must exist before the rename (guards against a false
    // positive where the assertion below passes only because nothing was
    // ever materialised).
    const before = await adminClone();
    expect(before.files).toContain(mappedFile(oldPath));
    expect(before.files).not.toContain(mappedFile(newPath));

    await db()
      .collection('pages')
      .updateOne({ _id: page._id }, { $set: { path: newPath } });
    await emitAndWaitUntilPlaced(
      () => pageEvent.emit('rename', { page, oldPath, newPath }),
      [page._id.toString()],
    );

    const after = await adminClone();
    expect(after.files).not.toContain(mappedFile(oldPath));
    expect(await after.read(mappedFile(newPath))).toBe(page.body);
  });

  // ----------------------------------------------------------------------
  // Contract: when a single public page becomes "only me", it disappears
  // from the clone of everyone except the granted user — including the
  // page's creator when someone else was granted.
  // ----------------------------------------------------------------------
  it("single-page grant change to only-me removes the file from every clone but the granted user's", async () => {
    const path = '/vault-e2e-grant-change/page';
    const [page] = await seedPublicPages([path]);
    const cloneHasFile = async (pat: string): Promise<boolean> => {
      const dir = await cloneAuthenticated(pat);
      tmpDirs.push(dir);
      return (await listFiles(dir)).includes(mappedFile(path));
    };
    expect(await cloneHasFile(VAULT_E2E_CONFIG.admin.pat)).toBe(true);

    await db()
      .collection('pages')
      .updateOne(
        { _id: page._id },
        {
          $set: {
            grant: PageGrant.GRANT_OWNER,
            creator: new mongoose.Types.ObjectId(VAULT_E2E_CONFIG.admin.userId),
            grantedUsers: [
              new mongoose.Types.ObjectId(VAULT_E2E_CONFIG.member.userId),
            ],
          },
        },
      );
    await emitAndWaitUntilPlaced(
      () => pageEvent.emit('update', page, null),
      [page._id.toString()],
    );

    expect(await cloneHasFile(VAULT_E2E_CONFIG.admin.pat)).toBe(false);
    expect(await cloneHasFile(VAULT_E2E_CONFIG.member.pat)).toBe(true);
  });

  // ----------------------------------------------------------------------
  // Contract: renaming a page with descendants relocates the descendant
  // files in the clone. PageService emits one 'updateMany' per batch of
  // descendants.
  // ----------------------------------------------------------------------
  describe('descendant rename', () => {
    /** Moves the descendants one per batch. */
    const renameDescendantsInBatches = async (
      descendants: readonly SeededPage[],
      fromPath: string,
      toPath: string,
    ): Promise<void> => {
      for (const page of descendants) {
        // biome-ignore lint/performance/noAwaitInLoops: batches arrive one after another
        await moveBatch([page], fromPath, toPath);
      }
    };

    it('moves every descendant file to the new directory with its body unchanged', async () => {
      const descendants = await seedPublicPages([
        '/vault-e2e-subtree/a/x',
        '/vault-e2e-subtree/a/deep/y',
      ]);

      await renameDescendantsInBatches(
        descendants,
        '/vault-e2e-subtree/a',
        '/vault-e2e-subtree/c',
      );

      const clone = await adminClone();
      expect(clone.files).not.toContain('vault-e2e-subtree/a/x.md');
      expect(clone.files).not.toContain('vault-e2e-subtree/a/deep/y.md');
      expect(await clone.read('vault-e2e-subtree/c/x.md')).toBe(
        descendants[0].body,
      );
      expect(await clone.read('vault-e2e-subtree/c/deep/y.md')).toBe(
        descendants[1].body,
      );
    });

    it('keeps the files already in the destination directory', async () => {
      const [existing, ...descendants] = await seedPublicPages([
        '/vault-e2e-merge/c/existing',
        '/vault-e2e-merge/a/x',
      ]);

      await renameDescendantsInBatches(
        descendants,
        '/vault-e2e-merge/a',
        '/vault-e2e-merge/c',
      );

      const clone = await adminClone();
      expect(await clone.read('vault-e2e-merge/c/existing.md')).toBe(
        existing.body,
      );
      expect(await clone.read('vault-e2e-merge/c/x.md')).toBe(
        descendants[0].body,
      );
    });

    it('renames a page under itself without nesting its files any deeper', async () => {
      const [renamedPage, ...descendants] = await seedPublicPages([
        '/vault-e2e-nest/a',
        '/vault-e2e-nest/a/x',
        '/vault-e2e-nest/a/y',
      ]);

      // PageService emits 'rename' for the page itself before it renames
      // the descendants.
      await db()
        .collection('pages')
        .updateOne(
          { _id: renamedPage._id },
          { $set: { path: '/vault-e2e-nest/a/b' } },
        );
      await emitAndWaitUntilPlaced(
        () => pageEvent.emit('rename', { page: renamedPage }),
        [renamedPage._id.toString()],
      );
      await renameDescendantsInBatches(
        descendants,
        '/vault-e2e-nest/a',
        '/vault-e2e-nest/a/b',
      );

      const clone = await adminClone();
      expect(
        clone.files.filter((f) => f.startsWith('vault-e2e-nest/')).sort(),
      ).toEqual([
        'vault-e2e-nest/a/b.md',
        'vault-e2e-nest/a/b/x.md',
        'vault-e2e-nest/a/b/y.md',
      ]);
    });

    it('shows descendants edited between two batches of a rename at their new paths with the edited bodies', async () => {
      const from = '/vault-e2e-held/from';
      const to = '/vault-e2e-held/to';
      const [moved, pending] = await seedPublicPages([
        `${from}/moved`,
        `${from}/pending`,
      ]);
      /** Saves a new revision of the page and announces the save. */
      const edit = async (page: SeededPage): Promise<string> => {
        const revision = new mongoose.Types.ObjectId();
        const body = `# ${page.path}\nedited during the rename\n`;
        await db()
          .collection('revisions')
          .insertOne({ _id: revision, body, pageId: page._id });
        await db()
          .collection('pages')
          .updateOne({ _id: page._id }, { $set: { revision } });
        await emitAndWaitUntilPlaced(
          () => pageEvent.emit('update', page, null),
          [page._id.toString()],
        );
        return body;
      };

      await moveBatch([moved], from, to);
      const editedBodyOfMoved = await edit(moved);
      const editedBodyOfPending = await edit(pending);
      await moveBatch([pending], from, to);

      const clone = await adminClone();
      const files = clone.files.filter((f) => f.startsWith('vault-e2e-held/'));
      const bodies = await Promise.all(files.map(clone.read));
      expect(Object.fromEntries(files.map((f, i) => [f, bodies[i]]))).toEqual({
        'vault-e2e-held/to/moved.md': editedBodyOfMoved,
        'vault-e2e-held/to/pending.md': editedBodyOfPending,
      });
    });
  });

  // ----------------------------------------------------------------------
  // Contract: the gateway authenticates against the PAT supplied in HTTP
  // Basic Auth. An invalid PAT must yield 401.
  //
  // We probe the HTTP layer directly: the vault contract is
  // "Authorization: Basic <bad-pat> → 401", while a failing `git clone`
  // would only show how the git client reports it.
  // ----------------------------------------------------------------------
  it('HTTP request with invalid PAT returns 401', async () => {
    const url = `${VAULT_E2E_CONFIG.baseUrl}/vault.git/info/refs?service=git-upload-pack`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Basic ${Buffer.from('x:invalid-pat').toString('base64')}`,
      },
      redirect: 'manual',
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toMatch(/^Basic /);
  });
});
