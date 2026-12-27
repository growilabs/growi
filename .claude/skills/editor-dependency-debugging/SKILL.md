---
name: editor-dependency-debugging
description: Diagnose editor bugs that come from the CodeMirror / Lezer / Yjs dependency graph rather than from GROWI code - two copies of one package loaded at runtime, or a fix bumped in the wrong package. Use when the editor shows an unexplained runtime error (for example "Cannot read properties of undefined" inside @lezer or @codemirror), typed text vanishes or reverts after a few seconds, or a CodeMirror behavior bug looks version-related.
---

# Editor Dependency Debugging

CodeMirror, Lezer, and Yjs each need exactly one instance of their core packages at
runtime: they compare objects by class identity (`instanceof`, internal fields), so a
syntax tree or a document built by one copy breaks when another copy reads it. The
failure shows up far from its cause, as a crash in a parser or as edits that do not
merge, and it can appear after a change that touched no editor code (a dependency bump,
a bundling change). The overrides and the patch that fixed past cases are commented in
`pnpm-workspace.yaml`.

## 1. Check for two copies

Count the versions of the suspect package in the lockfile:

```bash
grep -oE "^  '?@(lezer/common|lezer/lr|codemirror/[a-z-]+)@[^:(']+" pnpm-lock.yaml | sort -u
```

Two versions of the same package are the likely cause. Then find which dependents pull
the older one (`pnpm why <package>`).

## 2. Find the package that owns the code path

Before bumping anything for a behavior bug, find which `@codemirror/*` package contains
the code that misbehaves (read the stack trace, or the package's source and CHANGELOG).
Bumping a neighboring package (for example `@codemirror/view` for a bug in
`@codemirror/commands`) changes nothing.

## 3. Fix

- **Duplicates by version**: bumping a direct dependency in `package.json` does not move
  transitive copies (`@uiw/*`, `codemirror`, `@replit/codemirror-*` keep their own
  ranges). Add an entry to `overrides:` in `pnpm-workspace.yaml`, with a comment saying
  why, as the existing CodeMirror / Lezer entries do.
- **Duplicates by format**: when a package's `exports` sends `import` and `require` to
  different files, an ESM importer and a CommonJS-only dependent load two instances of
  the same version. An override cannot fix that; patch the `exports` with
  `patchedDependencies`, as `patches/yjs@13.6.19.patch` does (both conditions point at
  the ESM build).
- Do not run a repository-wide `pnpm dedupe` for this: it moves unrelated dependencies
  across the whole lockfile.

## 4. Verify

Check the lockfile again (step 1), then reproduce the original symptom in the running
app. A component test or a CDN-bundled reproduction can load the packages differently
from the app's build, so it does not prove the fix.
