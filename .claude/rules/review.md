# Review

Applies when a person asks this session to review a code change: `/code-review`,
`/review`, `/kiro-validate-impl`, or a review asked for in plain words. It does not cover
design or spec validation, or `/simplify`. An explicit request from the user outranks
this file.

`/code-review` does not read `.claude/rules/`, the PR's description and comments, or the
spec, so this file adds what it leaves out. When a review runs without that skill (a
subagent briefed by hand, a kiro review), the rest of a sound review — tracing callers
for regressions, confirming each finding before reporting it — is on the reviewer.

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
and its recommended fixes to "Wrong behavior is a defect" and "Check a fix before you
recommend it" below. Relaying a verdict unchecked makes its mistakes yours.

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

Regressions come first: existing behavior outside what the change means to alter must
still work. Besides the callers of a touched function, check the other readers of a
changed response, document shape, event payload, or config, including changes you judge
out of scope. A priority the requester states adds to this one; drop it only when they
say so.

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

Beyond "does it work?" and "does it match the spec?", ask **"is this the right shape for
what this feature and location need?"** Judge which qualities matter most here
(correctness, latency, memory, security, readability, maintainability), state the
tradeoff, and check that the change resolves it well. `coding-style.md` and
`module-design.md` are the usual defaults (read `module-design.md` before judging module
shape from a diff alone); a well-argued deviation can itself be the right shape, and then
the default is what to revisit.

Work in this order, so that a part that should not exist is removed rather than polished:

1. **Scope** — map each change to the requirement it serves (spec, ticket, or PR
   description). A change that serves none is at least `important`: recommend splitting
   it out, or removing functionality nobody specified.
2. **Shape** — is it the least code that meets the requirement, type-safe, and in the
   framework's and repo's conventions? Does it fix the cause, or work around a symptom a
   maintainer will have to unwind? Where the types allowed a wrong value, was the type
   changed to rule it out, rather than held shut by a runtime branch plus a test?
3. **Defects** — then hunt for bugs in what is left.

"The rule says so" does not justify a fragile shape; name the rule as the thing to
revisit. Severities are `/code-review`'s (`important` / `nit` / `pre_existing`); the kiro
reviews keep their own. A spec-compliant change with a poor shape is normally `nit`, or
`important` when it hides coupling or will force a rewrite. In `/kiro-validate-impl`,
judge the feature whole (duplication across task seams, an abstraction that fights the
surrounding code); a poor emergent shape is normally a Warning, not `NO-GO`. The kiro
reviews have no design-quality item of their own; this section is that item.

## Check a Fix Before You Recommend It

Before you put a fix in a finding, or propose one in chat, ask of it the same question
you ask of the author's code. In particular:

- **Where does the state first go wrong?** Fix it there. A fix downstream of that point
  — delaying an update, adding a guard, special-casing a value — usually hides the wrong
  state or turns it into a different one.
- **What wrong state can the fix itself produce?** Walk the same timeline with the fix
  applied. If it shows another wrong state (for example "finished, yet shown as
  running"), it is not the fix.
- **Can the invalid state be made unrepresentable** instead of handled (`module-design.md`,
  "Make Invalid States Unrepresentable")? Can the fix delete code instead of adding it?

If you cannot answer these yet, say the fix is undecided rather than recommend one.
