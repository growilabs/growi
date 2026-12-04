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

## Write the Failing Test First

Before adding or changing behavior that an automated test can cover, write or edit the
test first and run it: it should
fail for the reason you expect. Then implement until it passes. A test that was never
seen failing may not test the change at all. For a change that is already made, adding
the test afterwards is fine; do not revert the change to redo it in this order.
(`/kiro-impl` enforces the same order through its own RED/GREEN gate.)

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

Whenever you write a test or review a change that adds or modifies tests, consult
both skills first:

| Skill | Apply it to |
|-------|-------------|
| **essential-test-design** (`.claude/skills/essential-test-design/SKILL.md`) | *What* to assert — test the observable contract, not the mechanism. Catches brittle implementation-spies and assertion-free "it didn't throw" tests. |
| **essential-test-patterns** (`.claude/skills/essential-test-patterns/SKILL.md`) | *How* to build the test — Vitest globals, RTL, Jotai scopes, type-safe mocking, module mocking strategy. |

This applies in every context, including review-time skills (`kiro-review`,
`kiro-validate-impl`, `kiro-verify-completion`): a test diff is not "good" until it
has been checked against essential-test-design (contract) and essential-test-patterns
(mechanics).

## Type-Safe Mocks — avoid type assertions (`as any`, `as unknown as T`, `as T`)

Mocking an interface/class? Use `mock<T>()` / `mock<T>({ ...overrides })` from
`vitest-mock-extended` (already a dependency). It returns a real `T` (no cast),
type-checks the overrides against the type, and auto-stubs everything you don't
specify — so it is both **type-safe** and **shorter** than a hand-built object.

Every assertion form defeats the type checker in some way and lets the mock drift
out of sync with the real type silently — prefer `mock<T>()` over all of them:

```typescript
// ❌ all of these escape type checking — the mock can rot as Crowi changes
const crowi = { searchService: { searchKeyword: vi.fn() } } as unknown as Crowi;
const crowi = { searchService: { searchKeyword: vi.fn() } } as Crowi;
const crowi = { searchService: { searchKeyword: vi.fn() } } as any;

// ✅ type-checked against Crowi, auto-stubs the rest
const crowi = mock<Crowi>({ searchService: { searchKeyword: vi.fn() } });
```

A type assertion in a test is only acceptable when removing it would cost more than
it saves (no type exists for the target, or one field needs real behavior). For the
full tolerance framework (4 tiers) and the `mock<T>` patterns, see the **Type-Safe
Mocking** section of the `essential-test-patterns` skill.
