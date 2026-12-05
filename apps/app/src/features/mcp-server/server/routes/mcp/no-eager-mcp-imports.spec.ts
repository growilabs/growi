import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { BOOT_ENTRYPOINTS } from '~/test-utils/boot-entrypoints';
import {
  formatViolation,
  traceStaticImportChains,
} from '~/test-utils/static-import-graph';

// The MCP SDK may only be reached through the dynamic import() in
// lazy-mcp-request-handler.ts, and the MCP path must not pull in Mastra
// (see apps/app/.claude/rules/server-boot-imports.md and the design's
// Guard / Drift Specs).

const SRC_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../..',
);

const MCP_SDK = /^@modelcontextprotocol\//;
const MASTRA = /^@mastra\//;

// Loaded at boot: express-init mounts the router, and the admin API is mounted
// under the admin routes.
const MCP_LIGHT_ROOTS = [
  'features/mcp-server/server/routes/mcp/index.ts',
  'features/mcp-server/server/routes/admin-mcp-settings/index.ts',
] as const;

// Barrel of the transport-independent tool functions shared by Mastra and MCP.
const SHARED_AI_TOOLS_ROOTS = [
  'features/shared-ai-tools/server/index.ts',
] as const;

const MCP_HEAVY_ROOTS = [
  'features/mcp-server/server/routes/mcp/mcp-request-handler.ts',
] as const;

const findViolations = (
  entrypoints: readonly string[],
  bannedPattern: RegExp,
): string[] =>
  traceStaticImportChains({
    srcRoot: SRC_ROOT,
    entrypoints,
    bannedPattern,
  }).map(formatViolation);

const expectEveryRootExists = (
  roots: readonly string[],
  listName: string,
): void => {
  for (const root of roots) {
    expect(
      fs.existsSync(path.join(SRC_ROOT, root)),
      `traced root disappeared: ${root} — update ${listName}`,
    ).toBe(true);
  }
};

describe('boot-time import boundary for the MCP SDK', () => {
  it('has no static import chain from a boot entrypoint to @modelcontextprotocol/*', () => {
    const violations = findViolations(BOOT_ENTRYPOINTS, MCP_SDK);

    expect(
      violations,
      `Boot entrypoints must not statically reach the MCP SDK.\n` +
        `Load it only through lazy-mcp-request-handler's dynamic import().\n\n` +
        `${violations.join('\n\n')}`,
    ).toEqual([]);
  });

  it('still finds every boot entrypoint it traces from', () => {
    expectEveryRootExists(BOOT_ENTRYPOINTS, 'BOOT_ENTRYPOINTS');
  });
});

describe('import boundary for the MCP router and the MCP admin API', () => {
  it('has no static import chain from the router or the admin API to @modelcontextprotocol/*', () => {
    const violations = findViolations(MCP_LIGHT_ROOTS, MCP_SDK);

    expect(
      violations,
      `The MCP router and admin API must not statically reach the MCP SDK.\n\n` +
        `${violations.join('\n\n')}`,
    ).toEqual([]);
  });

  it('still finds every router and admin API root it traces from', () => {
    expectEveryRootExists(MCP_LIGHT_ROOTS, 'MCP_LIGHT_ROOTS');
  });
});

describe('import boundary between the MCP request handler and Mastra', () => {
  it('has no static import chain from the MCP request handler to @mastra/*', () => {
    const violations = findViolations(MCP_HEAVY_ROOTS, MASTRA);

    expect(
      violations,
      `The MCP request handler must not statically reach Mastra.\n` +
        `Import only the Mastra-free shared tool functions.\n\n` +
        `${violations.join('\n\n')}`,
    ).toEqual([]);
  });

  it('still finds every MCP request handler root it traces from', () => {
    expectEveryRootExists(MCP_HEAVY_ROOTS, 'MCP_HEAVY_ROOTS');
  });
});

describe('import boundary for the shared AI tools feature', () => {
  it('has no static import chain from features/shared-ai-tools to @mastra/* or @modelcontextprotocol/*', () => {
    const violations = findViolations(
      SHARED_AI_TOOLS_ROOTS,
      /^@(mastra|modelcontextprotocol)\//,
    );

    expect(
      violations,
      `features/shared-ai-tools must stay independent of Mastra and the MCP SDK.\n\n` +
        `${violations.join('\n\n')}`,
    ).toEqual([]);
  });

  it('still finds every shared AI tools root it traces from', () => {
    expectEveryRootExists(SHARED_AI_TOOLS_ROOTS, 'SHARED_AI_TOOLS_ROOTS');
  });
});
