import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { BOOT_ENTRYPOINTS } from '~/test-utils/boot-entrypoints';
import {
  formatViolation,
  traceStaticImportChains,
} from '~/test-utils/static-import-graph';

const SRC_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
);

// Same banned set as features/mastra's boot guard. This feature's server barrel
// is mounted at boot (and imported from the mastra side), so it must stay
// loadable without the AI stack.
const HEAVY_PACKAGE =
  /^(@mastra\/|@ai-sdk\/|ai$|tokenlens|openai(\/|$)|@azure\/identity(\/|$))/;
const SERVER_BARREL = 'features/change-proposal-ai/server/index.ts';

describe('change-proposal-ai server import boundary for heavy AI packages', () => {
  it('has no static import chain from the feature server barrel to the AI SDK packages', () => {
    const violations = traceStaticImportChains({
      srcRoot: SRC_ROOT,
      entrypoints: [SERVER_BARREL],
      bannedPattern: HEAVY_PACKAGE,
    });
    const formatted = violations.map(formatViolation);

    expect(
      formatted,
      `The feature server barrel must not statically reach heavy AI packages.\n\n` +
        `${formatted.join('\n\n')}`,
    ).toEqual([]);
  });

  it('has no static import chain from a boot entrypoint to the AI SDK packages', () => {
    const violations = traceStaticImportChains({
      srcRoot: SRC_ROOT,
      entrypoints: BOOT_ENTRYPOINTS,
      bannedPattern: HEAVY_PACKAGE,
    });
    const formatted = violations.map(formatViolation);

    expect(
      formatted,
      `Boot entrypoints must not statically reach heavy AI packages.\n\n` +
        `${formatted.join('\n\n')}`,
    ).toEqual([]);
  });

  it('still finds every entrypoint it traces from', () => {
    for (const entry of [SERVER_BARREL, ...BOOT_ENTRYPOINTS]) {
      expect(
        fs.existsSync(path.join(SRC_ROOT, entry)),
        `entrypoint disappeared: ${entry}`,
      ).toBe(true);
    }
  });
});
