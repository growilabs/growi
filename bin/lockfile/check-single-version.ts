#!/usr/bin/env node
/**
 * Fails when pnpm-lock.yaml holds two versions of a CodeMirror, Lezer or Yjs
 * package. `pnpm dedupe --check` alone passes when the ranges do not overlap.
 *
 * Usage: node bin/lockfile/check-single-version.ts
 */
import { readFileSync } from 'node:fs';

import { findVersionSplits, formatVersionSplits } from './single-version.ts';

const splits = findVersionSplits(
  readFileSync(new URL('../../pnpm-lock.yaml', import.meta.url), 'utf8'),
);

if (splits.length > 0) {
  process.stderr.write(`${formatVersionSplits(splits)}\n`);
  process.exitCode = 1;
}
