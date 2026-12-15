/**
 * processInstruction with the real placer and VaultNamespaceBuilder, a real
 * bare repository and a real MongoDB: page paths whose folder names git
 * would refuse to read.
 *
 * This worker's in-process server is stopped while each test runs, otherwise
 * its change stream would pick up and apply the seeded instructions.
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 */

import { describe, expect, it } from 'vitest';

import {
  type InstructionOutcome,
  processInstruction,
} from '../services/vault-instruction-processor.js';
import {
  issuePlacePages,
  markFormatCurrent,
  readFileAtHead,
} from './setup/instruction-integ-helpers.js';
import { groups, ns, pageFixtures } from './setup/placement-integ-helpers.js';
import { withServerStopped } from './setup/with-server-stopped.js';

const noWait = (): Promise<void> => Promise.resolve();

const REVISION_BODY_PREFIX = 'real-builder body of ';
const { seedPage, deleteOwnPages } = pageFixtures(REVISION_BODY_PREFIX);

async function placeAndProcess(pageId: string): Promise<InstructionOutcome> {
  const _id = await issuePlacePages([pageId]);
  return processInstruction(_id.toHexString(), {
    signal: new AbortController().signal,
    sleep: noWait,
  });
}

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'processInstruction with the real namespace builder',
  () => {
    it('keeps the namespace readable after placing a page under a directory named .git', async () => {
      await withServerStopped(
        async () => {
          await markFormatCurrent();
          const [gid] = groups(1);
          const namespace = ns(gid);

          expect(
            await placeAndProcess(
              await seedPage('/.git/hooks', gid, '/.git/hooks'),
            ),
          ).toBe('processed');
          expect(
            await placeAndProcess(await seedPage('/after', gid, '/after')),
          ).toBe('processed');

          expect(await readFileAtHead(namespace, '_.git/hooks.md')).toBe(
            `${REVISION_BODY_PREFIX}/.git/hooks`,
          );
          expect(await readFileAtHead(namespace, 'after.md')).toBe(
            `${REVISION_BODY_PREFIX}/after`,
          );
        },
        { cleanup: deleteOwnPages },
      );
    });
  },
);
