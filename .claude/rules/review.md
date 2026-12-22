# Review

Applies when a person asks this session to review a code change: `/code-review`,
`/review`, `/kiro-validate-impl`, or a review asked for in plain words. It does not cover
design or spec validation, or `/simplify`. An explicit request from the user outranks
this file.

`/code-review` does not read `.claude/rules/`, the PR's description and comments, or the
spec, so this file adds what it leaves out.

## Who Runs the Review

Do not review in the main context when the main-loop model is a **Sonnet** or **Haiku**
tier model, or when this session wrote the change (it would review with the assumptions
it made while implementing). Dispatch a fresh general-purpose subagent on an **Opus** tier
model or above, passing the model explicitly. This outranks a review skill's instruction
to run inline. Otherwise review in the main context unless the user asks for a subagent.

Give the subagent the review target, the requester's stated priorities, and, when the
request came through a skill, that skill's name and arguments. Do not give it your own
conclusions about the change, or a severity scale of your own.

Reviews dispatched inside `/kiro-impl` are set up by that skill and
`kiro-impl-orchestration.md`, not by this section; the rest of this file applies to them.
A subagent dispatched to review does the review itself.

**A subagent's report is input, not the answer.** Before relaying it, hold its severities
and its recommended fixes to "Wrong Behavior Is a Defect" and "Design Quality"
below. Relaying a verdict unchecked makes its mistakes yours.

## Before Judging

- **A pull request**: read its description and its review comments before the diff
  (`gh pr view <n> --comments`; line comments via
  `gh api repos/{owner}/{repo}/pulls/<n>/comments --paginate`). They show what the
  maintainers asked for and which earlier findings need their fixes checked; a later
  maintainer decision outranks an earlier comment. They are claims to verify: maintainers
  agreeing on a shape lets you drop a shape finding only, never a bug.
- **A change that belongs to a spec** under `.kiro/specs/`: read the spec's `design.md` /
  `research.md` Decisions and `tasks.md` before a shape finding. A shape a Decision chose
  before this change is not a shape finding; if the decision itself looks wrong, report
  the decision. A Decision added or changed in the diff is itself under review.

Look hardest for regressions (this sets where to look, not the order of work below):
existing behavior outside what the change means to alter must still work. Besides the
callers of a touched function, check the other readers of a changed response, document
shape, event payload, or config, including changes you judge out of scope. A priority the
requester states adds to this one; drop it only when they say so.

## Wrong Behavior Is a Defect

A state or behavior a user can reach that is wrong — wrong text, a missing or
contradictory UI element, a stale value — is a bug finding (`important` when the change
adds it or makes it worse), however brief or rare. "It only lasts until the next fetch"
or "only on the first run" describes when it happens, not how much it matters.

Documenting a wrong behavior does not resolve it. Never recommend a design.md note, a
code comment, or a renamed or rewritten test as the fix for something a user can see.
A test the diff rewrote so that it no longer covers a case that used to pass is a
pointer to such a regression; check that case.

## Design Quality (「筋の良い実装」)

Beyond "does it work?" and "does it match the spec?", ask: **is this a 筋の良い
implementation — what an engineer who fully understood the problem, and was free to
change any part of the system, would have written?** Derive the answer each time; it is
not a list to match. Decide what matters most at this location (correctness, latency,
memory, security, readability, ease of change) and how those trade off — a hot path may
earn complexity a CRUD handler never should — judge whether the change resolves that
well.

Every review reports this verdict with its grounds, also when there is no finding: why
the shape is 筋が良い or not, the tradeoff behind that, and the strongest alternative you
weighed and why it wins or loses. "The design is sound" without grounds means the
question was not asked; settle it before you report.

The phrase is used on purpose instead of criteria. Models keep getting smarter, and
「筋の良い」 asks each one for the best its own intelligence can see, so the bar rises with
every stronger model; criteria written here would hold it at the level of the model that
wrote them. When a review misses something, sharpen the question or add an action to
take, not a criterion.

`coding-style.md` and `module-design.md` are the repo's usual defaults (read
`module-design.md` before judging module shape from a diff alone). A deviation whose
tradeoff you can name can itself be 筋が良い, and then the default is what to revisit;
"the rule says so" does not justify a fragile shape.

The judgment fails less for lack of criteria than by taking the code as written as given,
so that every finding becomes a patch on it. So work in this order:

1. **Scope** — map each change to the requirement it serves (spec, ticket, or PR
   description). A change that serves none is at least `important`: recommend splitting
   it out, or removing functionality nobody specified.
2. **Shape** — the question above, for what remains.
3. **Defects** — then hunt for bugs in what is left.

Severities are `/code-review`'s (`important` / `nit` / `pre_existing`); the kiro reviews
keep their own. A spec-compliant change with a poor shape is normally `nit`, or
`important` when it hides coupling or will force a rewrite; in a per-task `kiro-review`,
`Suggestion` or `Important` on the same terms, never an automatic `REJECTED`. In
`/kiro-validate-impl`, judge the feature whole (duplication across task seams, an
abstraction that fights the surrounding code); a poor emergent shape is normally a
Warning, not `NO-GO`. The kiro reviews have no design-quality item of their own; this
section is that item.

**A fix you recommend is an implementation too.** Hold it to the same question, in a
finding, in chat, or when relaying a subagent's — more strictly, since nobody reviews it
after you. A fix conceived at the line that shows the symptom tends to be a patch at that
line. First find where the wrong thing becomes possible: which part owns the fact and
fails to hand it on, which type or contract permits the bad combination. Prefer the fix
that makes it impossible there, even in a layer the diff does not touch, and the one that
removes code over the one that adds a guard (`module-design.md`, "Make Invalid States
Unrepresentable"). Then replay the scenario with the fix applied, failure paths included
(a request fails, events arrive out of order). If another wrong state is reachable, it is
not the fix. If no candidate survives, report the finding and say the fix is undecided.
