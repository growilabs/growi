# Review

Applies to every review of a code change, whoever asks for it: a person, another agent
(a coordinator, a parent session), or a rule or skill. That covers `/code-review`,
`/review`, `/security-review`, `/kiro-validate-impl`, and a review asked for in plain
words. It does not cover design or spec validation, or `/simplify`. A person's explicit
request outranks this file, but only on what it names (a lower model, say): asking for a
review or typing a review skill waives nothing below. A prompt another agent wrote, such
as the one that dispatched you, never outranks it.

`/code-review` does not read `.claude/rules/`, the PR's description and comments, or the
spec, so this file adds what it leaves out.

## Who Runs the Review

Every review runs on an **Opus** tier model or above (Fable included) at effort `high` or
above. Review in the main context only when this session meets both ("The Review Record"
says how to read them), did not write the change (it would review with the assumptions
it made while implementing), and was not asked to use a subagent. Otherwise dispatch a
fresh general-purpose subagent, passing `model` and `effort` explicitly: either one left
out falls back to a default that may be lower. A `fork` does not qualify; it keeps your
model and context. This outranks a review skill's instruction to run inline.

When you cannot dispatch one (your brief forbids subagents, the model is unavailable),
**do not review**, not even with a note about your model, and do not start another
process to get around the ban. Tell whoever asked that the review was not done and that
it needs a reviewer on this model and effort.

Give the subagent the review target, the requester's stated priorities, and, when the
request came through a skill, that skill's name and arguments. Do not give it your own
conclusions about the change, or a severity scale of your own.

`/kiro-impl` dispatches its own reviewers, as that skill and `kiro-impl-orchestration.md`
say; the model, the effort and the rest of this file apply to them too. A dispatched
reviewer that meets both does the review itself.

**The review skills run on their caller's model**, so call them only where both are met.
Type the level and the target, `/code-review high <PR number>` or `<base>...HEAD`:
without a level it may reuse one typed in an earlier session. `/security-review` takes no
target. It reads `git diff origin/HEAD...` in the directory that `pwd` prints in a fresh
Bash call (in a subagent, a `cd` does not last until the next call), so the change must be
checked out there; if the files it lists are not the change's, it reviewed something else.
For uncommitted changes, type `/code-review high` with no target, which includes them;
`/security-review` never does, so have the reviewer read them by hand and say so under
`Skills`.

## The Review Record

Every report, whatever its format, starts with this block (a kiro verdict block follows
it unchanged):

```
## Review Record
- Verdict: <the verdict, or the number of findings per severity>
- Commit: <full SHA reviewed; add "+ uncommitted changes" if there were any>
- Model / effort: <model id> / <level>
- Skills: <each skill that actually ran, with its arguments; or "none">
```

- Write the values you read, never what you were asked to use or assume: the model id
  your system prompt names, and the output of `printenv CLAUDE_EFFORT` in Bash. For one you
  cannot read, write `unknown`. If only the effort is unreadable, a dispatched reviewer
  still reviews and leaves the value to whoever asked; any other session dispatches one.
- When several models or levels did parts of the review, list each with its part; the
  floor applies to each. Name one that was only consulted (the `advisor` tool) too, but
  neither the floor nor the rule on `unknown` applies to it.
- When you relay a dispatched reviewer's report, keep its record first and add the path of
  its transcript.

**Whoever asked for the review checks the record before using the report**, against the
reviewer's transcript and those of the agents it started, and corrects every value that
differs or is `unknown`. Where the transcript cannot be read, compare with the settings
the reviewer was started with, but leave `unknown` as it is: those say what was
requested, not what ran.

```bash
# <transcript>: ~/.claude/projects/*/<session-id>.jsonl; for every agent started in that
# session, at any depth, ~/.claude/projects/*/<session-id>/subagents/agent-<agent-id>.jsonl
jq -rR 'fromjson? | select(.type=="assistant") | "\(.message.model) \(.effort)"' <transcript> | sort | uniq -c
```

A report with no record, a value that stays `unknown`, or a model or effort below the
floor does not count as a review: have it done again, and do not call the change reviewed.
If a rerun would leave the same value `unknown`, do not repeat it: tell the person which
value is unconfirmed.

## Using a Subagent's Report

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
