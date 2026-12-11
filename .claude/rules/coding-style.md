# Coding Style

General coding standards for all code in the GROWI monorepo.

## Immutability

Do not mutate React state, props, or values that other code also holds; return a new
object instead. This does not cover APIs built around mutation, such as setting fields
on a Mongoose document and calling `save()`, or filling a local array inside the
function that created it.

```typescript
// ❌ WRONG: mutates a value the caller still holds
pages[index].title = newTitle;

// ✅ CORRECT
const updatedPages = pages.map(p => (p.id === id ? { ...p, title: newTitle } : p));
```

## Module Design

The module-shape conventions live in `module-design.md`, which loads when you read or
write a source file under `apps/`, `packages/`, or `bin/`, or a spec document under
`.kiro/specs/`, with the file tools. If it is not in your context when you design, write,
or restructure a module, read it. It covers: Pure Function Extraction, Data-Driven
Control over Hard-Coded Mode Checks, Executors Take Their Work-Set as Input, Factory
Pattern with Encapsulated Metadata, Responsibility-Based Submodule Decomposition, Make
Invalid States Unrepresentable, Module Public Surface (one `index.ts` barrel per module
directory, exporting only what external callers need), and class fields that a
base-class constructor sets (`declare`).

The review conventions (formerly "Reviewing for Design Quality" in this file) are in
`review.md`.

## Export Style

**Prefer named exports** over default exports:

```typescript
// ✅ Good
export const MyComponent = () => { };

// ❌ Avoid (exception: Next.js pages)
export default MyComponent;
```

Named exports give reliable IDE rename, better tree shaking, and unambiguous import names.

## Comments

**Write comments in English.** Only comment when the WHY is non-obvious (hidden constraints, invariants, workarounds). Do not restate what the code does — let naming do that work. If a reader can already tell what a module or function does from its name and shape, spelling that out again in a comment only adds a second thing to keep in sync with the code; the extra comment always drifts out of date first.

**Don't duplicate a spec's WHY in code.** When the reasoning behind a piece of code is already recorded in a spec (`design.md`/`research.md`'s Decisions, Findings, or an incident writeup), point to it instead of re-explaining it in the comment. Two copies of the same rationale means one of them goes stale silently.

```typescript
// ❌ WRONG: re-explains a decision already written out in research.md
// POEditor exports an untranslated term as an empty string (once the
// project's Fallback Language is unset) rather than omitting it. An
// empty string here means "no translation yet", not "translation is
// now blank" or "key removed" -- skip it so a run with many
// still-untranslated terms never overwrites or deletes existing
// content based on their absence of a translation.
if (afterValue === '') { continue; }

// ✅ CORRECT: one line, points to the spec for the full reasoning
// '' means "not yet translated in POEditor", never a real value (see
// research.md's fallback-language Decision).
if (afterValue === '') { continue; }
```

**Don't narrate the task, review, or incident that produced the code.** "Regression for the incident where..." or "found in review" belongs in the commit message and PR description — that history is already in git, and restating it as standing prose in the file just rots once a reader lacks that context. A test name that already states the behavior under test needs no comment restating it on top.

## Test File Placement

Co-locate tests with source files.

- Unit: `*.spec.{ts,js}`
- Integration: `*.integ.ts`
- Component: `*.spec.{tsx,jsx}`

## Cross-Platform Compatibility

GROWI must work on Windows, macOS, and Linux. Never use platform-specific shell commands in npm scripts.

```json
// ❌ WRONG: Unix-only
"clean": "rm -rf dist"

// ✅ CORRECT: Cross-platform
"clean": "rimraf dist"
```

- Use `rimraf` instead of `rm -rf`
- Use Node.js one-liners or cross-platform tools (`cpy-cli`, `cpx2`) instead of `cp`, `mv`, `echo`, `ls`
- Never assume a POSIX shell in npm scripts
