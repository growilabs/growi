# Coding Style

General coding standards for all code in the GROWI monorepo.

## Immutability

Create new objects instead of mutating existing ones:

```typescript
// ❌ WRONG: Mutation
user.name = name;
pages[index].title = newTitle;

// ✅ CORRECT: Immutable update
return { ...user, name };
const updatedPages = pages.map(p => (p.id === id ? { ...p, title: newTitle } : p));
```

## File Organization

MANY SMALL FILES > FEW LARGE FILES:

- **High cohesion, low coupling** — every symbol in a file should share a single responsibility; if you struggle to name the file, it probably has too many
- 200–400 lines typical, 800 max
- Functions < 50 lines
- Extract utilities from large components
- Organize by feature/domain, not by type

## Module Design: Separation of Concerns

### Pure Function Extraction

When a framework-specific wrapper (React hook, Express middleware, CodeMirror extension handler, etc.) contains non-trivial logic, extract the core logic as a **pure function** and reduce the wrapper to a thin adapter. This enables reuse across contexts and makes unit testing straightforward.

```typescript
// ✅ Pure function — testable, reusable from hooks, keymaps, shortcuts, etc.
// services-internal/markdown-utils/toggle-markdown-symbol.ts
export const toggleMarkdownSymbol = (view: EditorView, prefix: string, suffix: string): void => {
  // Pure logic
};

// React hook wrapper
export const useInsertMarkdownElements = (view?: EditorView) => {
  return useCallback((prefix, suffix) => {
    if (view == null) return;
    toggleMarkdownSymbol(view, prefix, suffix);
  }, [view]);
};

// Emacs command wrapper
EmacsHandler.addCommands({
  markdownBold(handler: { view: EditorView }) {
    toggleMarkdownSymbol(handler.view, '**', '**');
  },
});
```

**Applies to**: React hooks, Express/Koa middleware, CLI command handlers, CodeMirror extension callbacks, test fixtures — any framework-specific adapter that wraps reusable logic.

### Data-Driven Control over Hard-Coded Mode Checks

Replace conditional branching on mode/variant names with **declared metadata** that consumers filter generically. This eliminates the need to update consumers when adding new modes.

```typescript
// ❌ WRONG: Consumer knows mode-specific behavior
if (keymapModeName === 'emacs') {
  return sharedKeyBindings;
}
return [formattingBindings, ...sharedKeyBindings];

// ✅ CORRECT: Module declares its overrides, consumer filters generically
// Keymap module returns: { overrides: ['formatting', 'structural'] }
const activeBindings = allGroups
  .filter(group => group.category === null || !overrides?.includes(group.category))
  .flatMap(group => group.bindings);
```

### Executors Take Their Work-Set as Input (Don't Own It)

Keep **"how to do X"** separate from **"what to do X to"**. A module whose job is to
*perform* an operation over a set of items — a loader, runner, batch processor,
dispatcher, pipeline assembler — should receive that set as a **parameter**, not
`import` the specific dataset itself. Declare the set once in a dedicated module;
every consumer (the executor **and** any validator/drift test) reads that single
source.

Why: the executor keeps one responsibility (the mechanism), stays reusable with
any input, and is unit-testable with a small fixture list. The declaration stays
the single source of truth, so adding/removing an item is a one-file change that
never touches the executor.

```typescript
// ❌ WRONG: the loader owns *what* to load — coupled to one dataset, hard to test
// esm-plugin-loader.ts
import { ADOPTED_PLUGINS } from './plugin-set';
export async function loadPlugins(baseDir: string) {
  return Promise.all(ADOPTED_PLUGINS.map(d => dynamicImport(d.specifier ?? d.name, baseDir)));
}

// ✅ CORRECT: the caller passes what to load; the loader only loads
// esm-plugin-loader.ts — pure, reusable, testable with any declaration list
export async function loadPlugins(
  baseDir: string,
  declarations: readonly PluginDeclaration[],
) {
  return Promise.all(declarations.map(d => dynamicImport(d.specifier ?? d.name, baseDir)));
}
// caller composes:  loadPlugins(__dirname, ADOPTED_PLUGINS)
// plugin-set.ts stays the single source the loader AND the drift test both read
```

**Corollary — declare items in the set, don't special-case them in the executor.**
If an item belongs to the set, add it to the declaration (encode order/options/
variant as data) rather than branching for it inside the loop. A positional
`if (item === 'the-last-one') doSpecialThing()` is a sign the declaration is
incomplete. Reserve executor-side branches for genuinely **runtime-computed**
inputs (e.g. a value built from another async load), not static configuration.

**Applies to**: plugin/middleware registries, job runners, migration/seed runners,
codegen over a manifest, route tables, any "iterate a list and act on each" module.

### Factory Pattern with Encapsulated Metadata

When a module produces a value that needs consumer-side configuration (precedence, feature flags, etc.), **bundle the metadata alongside the value** in a structured return type. This keeps decision-making inside the module that has the knowledge.

```typescript
// ❌ WRONG: Consumer decides precedence based on mode name
const wrapWithPrecedence = mode === 'vim' ? Prec.high : Prec.low;
codeMirrorEditor.appendExtensions(wrapWithPrecedence(keymapExtension));

// ✅ CORRECT: Factory encapsulates its own requirements
interface KeymapResult {
  readonly extension: Extension;
  readonly precedence: (ext: Extension) => Extension;
  readonly overrides: readonly ShortcutCategory[];
}
// Consumer applies generically:
codeMirrorEditor.appendExtensions(result.precedence(result.extension));
```

### Responsibility-Based Submodule Decomposition

When a module grows beyond ~200 lines or accumulates multiple distinct responsibilities, split into submodules **by responsibility domain** (not by arbitrary size). Each submodule should be independently understandable.

```
// ❌ WRONG: One large file with mixed concerns
keymaps/emacs.ts  (400+ lines: formatting + structural + navigation + save)

// ✅ CORRECT: Split by responsibility
keymaps/emacs/
├── index.ts          ← Factory: composes submodules
├── formatting.ts     ← Text styling commands
├── structural.ts     ← Document structure commands
└── navigation.ts     ← Movement and editing commands
```

### Make Invalid States Unrepresentable (Don't Patch the Type Hole with a Test)

When a bug exists because the types allowed a wrong value or a mix-up, fix the
type, not the symptom. Do not close the hole with a runtime branch plus a
regression test alone.

- **Never carry an internal sentinel in the same field as untrusted input.**
  A magic value shares one channel with caller-supplied data, so validation
  cannot tell them apart. Use a discriminated union so the internal case cannot
  be produced from outside.
- **Validate at the boundary, then wrap.** Input that bypasses the route's
  validators (AI tools, internal callers) is checked where it enters the
  service and converted into the typed shape once; downstream code trusts the
  type.
- **A test for such a hole is a boundary check, not the fix.** Add it after the
  type change, to assert that malformed input is refused. If the only
  protection is a test plus an `if (action === ...)` branch, the design is still
  wrong — say so in review and recommend the type change.

```typescript
// ❌ WRONG: the internal sentinel travels in the field that also carries caller input
interface ApplyTarget {
  readonly operationKeys: readonly string[] | 'whole-proposal';
}

// ✅ CORRECT: the internal case is a separate variant no caller-supplied key list can produce
type ApplyTarget =
  | { readonly scope: 'whole' }
  | { readonly scope: 'operations'; readonly operationKeys: readonly string[] };
```

## Module Public Surface: Barrel Files & Directory Boundaries

Treat a directory as a **module with a single public entry point** (`index.ts`). The barrel declares the public API; everything else is an implementation detail.

### Rules

1. **One barrel per module directory.** `index.ts` is the sole export surface. Siblings/parents import only from the barrel, never reach into internal files.
2. **Re-export only what callers need.** If a symbol has no external caller, do not add it to the barrel. Expanding the surface is a deliberate decision, not a default.
3. **Nest subdirectories for cohesive internals.** When a module has a cluster of related files (DOM rendering, parsers, adapters), move them into a subdirectory with its own barrel. The parent barrel imports from that subdirectory without leaking its internals.
4. **Prefer `import { X } from './dom'` over `import { X } from './dom/widget'`.** Reaching through a barrel keeps the coupling at the module level, not the file level.

### Example (from `y-rich-cursors/` refactor)

```
y-rich-cursors/
├── index.ts                      ← Public API: only yRichCursors() + YRichCursorsOptions
├── plugin.ts                     ← Internal orchestrator
├── activity-tracker.ts           ← Internal
├── local-cursor.ts               ← Internal
├── viewport-classification.ts    ← Internal
└── dom/
    ├── index.ts                  ← Sub-barrel: exposes widget/theme/indicator to siblings only
    ├── widget.ts
    ├── theme.ts
    └── off-screen-indicator.ts
```

Before the refactor, `index.ts` re-exported `RichCaretWidget`, `createOffScreenIndicator`, `ScrollCallbackRef`, etc. — internal details leaked as public API. After: the top-level barrel exposes the single `yRichCursors` entry point, and DOM concerns live behind `dom/index.ts` so that sibling modules (`plugin.ts`) can consume them without making them part of the module's external contract.

**When adding a new file, ask**: is this intended for external callers? If no, it does not belong in the top-level barrel. If it is one of several related internals, consider a subdirectory.

## Naming Conventions

- **camelCase** — variables, functions
- **PascalCase** — classes, interfaces, types, React components
- **UPPER_SNAKE_CASE** — constants
- **PascalCase** file — React components (`Button.tsx`)
- **kebab-case** file — utilities (`page-utils.ts`)
- **lowercase** directory — `features/page-tree/`, `utils/`

## Export Style

**Prefer named exports** over default exports:

```typescript
// ✅ Good
export const MyComponent = () => { };

// ❌ Avoid (exception: Next.js pages)
export default MyComponent;
```

Named exports give reliable IDE rename, better tree shaking, and unambiguous import names.

## Type Safety

Always provide explicit types for function parameters and return values. Use `import type` for type-only imports.

```typescript
function createPage(path: string, body: string): Promise<Page> { /* ... */ }

import type { PageData } from '~/interfaces/page';
```

## Error Handling

Handle errors comprehensively — log with context, rethrow with a user-friendly message:

```typescript
try {
  return await riskyOperation();
} catch (error) {
  logger.error('Operation failed:', { error, context });
  throw new Error('Detailed user-friendly message');
}
```

## Async/Await

Prefer `async/await` over `.then()` chains.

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

## Git Commit Messages

Conventional commits:

```
<type>(<scope>): <subject>

<body>
```

Types: `feat`, `fix`, `refactor`, `test`, `docs`, `chore`.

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

## Code Quality Checklist

Before marking work complete:

- [ ] Code is readable and well-named
- [ ] Functions are small (<50 lines)
- [ ] Files are focused (<800 lines) and **highly cohesive** (one responsibility per file; filename describes all symbols)
- [ ] No deep nesting (>4 levels)
- [ ] Proper error handling
- [ ] No `console.log` (use logger)
- [ ] No mutation (immutable patterns used)
- [ ] Named exports (except Next.js pages)
- [ ] English comments, none restating WHAT the code does, none duplicating a WHY already written in a spec's design.md/research.md, none narrating the task/review/incident that produced the change
- [ ] Co-located tests
- [ ] Non-trivial logic extracted as pure functions from framework wrappers
- [ ] No hard-coded mode/variant checks in consumers (use declared metadata)
- [ ] **Executors/loaders/runners receive their work-set as input** (don't `import` the dataset); items are declared in a single source, not special-cased in the consumer
- [ ] Modules with multiple responsibilities split by domain
- [ ] No internal sentinel value shares a field with untrusted input (use a discriminated union); a type hole is fixed in the type, not by a runtime branch plus a test alone
- [ ] **Module public surface is minimal** — `index.ts` re-exports only what external callers need; internals stay unexported
- [ ] **Cohesive internals are grouped in subdirectories** with their own barrel, not flattened into the parent
- [ ] *(apps/app)* Import specifiers follow the no-extension convention — see `apps/app/.claude/rules/import-convention.md`

## Reviewing for Design Quality (「筋の良い実装」)

A change can pass its tests and match the spec and still be the *wrong shape*.
When reviewing — in any form: `/code-review`, `/review`, `kiro-review`,
`kiro-validate-impl`, or a review asked for in plain words — do not stop
at "does it work?" and "does it match the spec?" — also ask **"is this a sound,
well-shaped implementation (筋の良い実装)?"**

**"筋が良い" is not conformance to a fixed checklist.** It is the shape that best
fits *what this particular feature and location need*: first judge which qualities
matter most here — correctness, latency, memory footprint, security, readability,
maintainability — and how they trade off against each other, then check that the
implementation resolves that tradeoff well and executes it cleanly. The right call
is context-dependent: a hot path may earn complexity a CRUD handler never should; a
security boundary may justify verbosity that would be noise elsewhere. Reason about
the tradeoff from first principles and state it — the stronger the reviewing model,
the more this judgment should drive the verdict rather than rule-matching.

The rest of this file is the repo's **usual defaults** — what good normally looks
like here — a floor, not a ceiling. Treat the markers below as the common case, and
expect a well-reasoned deviation to be *itself* 筋が良い when the reviewer names the
tradeoff that justifies it:

- **Right seams** — logic sits in the layer that owns it; non-trivial logic is a
  pure function, not buried in a framework wrapper; no needless coupling introduced.
- **No needless complexity** — the simplest shape that meets the requirement; no
  speculative abstraction, no over-engineering, no dead branches.
- **Idiomatic and consistent** — reads like the surrounding code (naming, exports,
  immutability, error handling), not a foreign transplant.
- **Single source of truth** — no drift-prone duplication; mode/variant behavior is
  data-driven; executors take their work-set as input rather than hard-coding it.
- **Not a workaround in disguise** — it addresses the actual cause, rather than
  papering over a symptom in a way a maintainer would have to unwind later.
- **Type holes closed in the type** — where the types allowed a wrong value or a
  mix-up, the type itself was changed to rule it out; the hole is not held shut
  by a runtime branch plus a test alone.

These defaults must never veto a sound, explicitly-argued context judgment. If a
default and the tradeoff judgment conflict, the judgment wins and the default is the
thing to revisit — not the code. This section anchors the question; it does not cap
the answer.

### Scope and shape before defects

A bug-hunting recipe (such as `/code-review`'s) or the requester's stated priority
("regressions first, then performance") sets where to look hardest. It does not
replace the question above. Hunting defects first anchors the review on the code
as written: every finding turns into a patch to that code, and a part that should
not exist gets polished instead of removed. So work in this order:

1. **Scope** — map each change in the diff to the requirement it serves (the spec;
   without a spec, the ticket or PR description). A change that serves none is out
   of scope. Recommend splitting it into its own PR. For functionality nobody
   specified, recommend removing it, or adding it to the spec first if it is truly
   needed. Do not review its details as if it belonged.
2. **Shape** — for what remains: is it the least code that meets the requirement,
   type-safe and robust, and does it follow the framework's and the repo's
   conventions?
3. **Defects** — only then hunt for bugs in what is left.

**Prefer fixes that remove code.** When a finding can be fixed either by deleting
the code that causes it or by adding code around it, recommend the deletion. Hold
your own suggested fixes to the same bar as the author's code before reporting
them: a new helper, guard, upgrade note, or abstraction that compensates for a part
that need not exist is the wrong fix.

**Following a repo rule is not, by itself, a justification.** When an author's
stated reason is "the rule says so" and the rule leads to a fragile shape, say so,
and name the rule as the thing to revisit.

**Severity discipline.** A spec-compliant change with a poor shape is normally a
`Suggestion` or `Important` finding, not an automatic rejection — reserve blocking
for a shape that is genuinely hard to maintain, hides coupling, or will force a
rewrite. An out-of-scope change or unspecified functionality is at least
`Important`. Design-quality review sharpens the result; it is not a license to loop on
taste. (See `kiro-review` for the task-local severity model.)
