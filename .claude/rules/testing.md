# Testing Rules

## Package Manager

Run tests with `pnpm`, not `npx`.

```bash
# ❌ WRONG
npx vitest run yjs.integ

# ✅ CORRECT
pnpm vitest run yjs.integ
```

## Test Execution Commands

### Individual Test File (from package directory)

```bash
# Use partial file name - Vitest auto-matches
pnpm vitest run yjs.integ
pnpm vitest run helper.spec
pnpm vitest run Button.spec

# Flaky test detection
pnpm vitest run yjs.integ --repeat=10
```

- Use **partial file name** (no `src/` prefix or full path needed)
- No `--project` flag needed (Vitest auto-detects from file extension)

### All Tests for a Package (from monorepo root)

```bash
turbo run test --filter @growi/app
```

## Timeouts

When a test fails by timing out, do not fix it by raising the limit (the test's own
timeout, `testTimeout` / `hookTimeout`, or a longer `waitFor`). First find what takes the
time, then make the test do less: drop operations that are not needed to observe the
behavior, share setup, or wait on the actual condition instead of a fixed delay. That
neighboring tests already use a longer limit is not a reason.

If a longer limit is really needed, say what takes how long and ask the user before
changing it. When a subagent reports that it extended a timeout or added waiting, do not
accept the change until it has explained what is slow and what could be removed; say so
in the brief you give an implementer.

## Tests That Fail Only When Run in Parallel

Tests run in parallel to keep CI short. When a test fails only under parallel execution,
do not fix it by turning parallelism off (`--no-file-parallelism`, `fileParallelism: false`,
`describe.sequential`, or moving the file to a serial project). That hides what the tests
share and gives the CI time back.

Isolate what they share instead, per worker:

- **Database**: give each worker its own database name, as `apps/app/test/setup/mongo/`
  does with `VITEST_WORKER_ID`. A test that must empty whole collections gets a database
  namespace of its own (`*.exclusive.integ.ts` in `apps/app/vitest.workspace.mts`), not a
  serial run.
- **A server under test**: start it in-process from the test setup, with its own port and
  data directory per worker, and stop it in `afterAll`. Do not spawn and kill an OS
  process from the tests, and do not add server start/stop steps to the CI workflow.

If serial execution is really needed, say why isolation is not possible and ask the user
before changing it.

## Essential Test Skills

When you write a test, or review a diff that adds or changes tests (including inside
`kiro-review`, `kiro-validate-impl` and `kiro-verify-completion`), check it against
**essential-test-design** (what to assert: the observable contract, not the mechanism) and
**essential-test-patterns** (how to build it in this repo).

Mock an interface or class with `mock<T>()` from `vitest-mock-extended`, not a hand-built
object cast with `as any` / `as unknown as T` / `as T`; a cast lets the mock drift from the
type silently. When a cast is still acceptable is in essential-test-patterns, "Type-Safe
Mocking".
