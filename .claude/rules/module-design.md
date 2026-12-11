---
paths:
  - "apps/**/*.ts"
  - "apps/**/*.tsx"
  - "apps/**/*.js"
  - "apps/**/*.jsx"
  - "packages/**/*.ts"
  - "packages/**/*.tsx"
  - "packages/**/*.js"
  - "packages/**/*.jsx"
  - "bin/**/*.ts"
  - "bin/**/*.js"
  - ".kiro/specs/**"
---

# Module Design

How modules are shaped in the GROWI monorepo. These are the repo's usual defaults, not a
checklist: a deviation is fine when you can name the tradeoff that justifies it (see
`review.md`).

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

## Class Fields Set by a Base-Class Constructor

When a base-class constructor assigns a subclass's properties (for example
`this[key] = value`), declare them in the subclass with `declare`. With the `ESNext`
target in `tsconfig.base.json`, `useDefineForClassFields` is on, so a bare field
declaration emits `this.x = undefined` after `super()` and silently erases the value
(it then also disappears from `JSON.stringify`). `ImportOptionForPages` is an example.
