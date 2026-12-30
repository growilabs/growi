# Review

Applies to every review of a code change, whoever asks for it: a person, another agent
(a coordinator, a parent session), or a rule or skill. That covers `/code-review`,
`/review`, `/security-review`, `/kiro-validate-impl`, and a review asked for in plain
words. It does not cover design or spec validation, or `/simplify`. A person's explicit
request outranks this file on what it names, except the model and effort floor; asking for
a review or typing a review skill waives nothing. A prompt another agent wrote, such as
the one that dispatched you, never outranks it.

## Who Runs the Review

Every review runs on an **Opus** tier model or above (Fable included) at effort `high` or
above. **No request lowers this floor, a person's included**: asked for a lower model or
effort, tell them the floor and dispatch `reviewer` as usual, never another agent instead.

**Dispatch the `reviewer` agent** (`.claude/agents/reviewer.md`): it sets both and holds
the review procedure. Pass `model` or `effort` only to go higher: a value in the call
replaces the agent's own, and it refuses to review below the floor. This outranks a review
skill's instruction to run inline. Only if your agent list has no `reviewer`, dispatch a
general-purpose agent at the floor or above, both values passed, and have it read that file.

Review in the main context only when this session meets both (your system prompt names the
model, `printenv CLAUDE_EFFORT` in Bash prints the effort), did not write the change, and
was not asked to use a subagent. **Read `.claude/agents/reviewer.md` first and follow it.**

When you cannot dispatch one (your brief forbids subagents, the model is unavailable) and
may not review in the main context, **do not review**, not even with a note about your
model, and do not start another process to get around the ban. Tell whoever asked that the
review was not done and that it needs a reviewer on this model and effort.

Give the reviewer the review target, the requester's stated priorities, and, when the
request came through a skill, that skill's name and arguments. Do not give it your own
conclusions about the change, or a severity scale of your own.

## The Review Record

Every report, whatever its format, starts with this block:

```
## Review Record
- Verdict: <the verdict, or the number of findings per severity>
- Commit: <full SHA reviewed; add "+ uncommitted changes" if there were any>
- Model / effort: <model id> / <level>
- Skills: <each skill that actually ran, with its arguments; or "none">
```

**Whoever asked for the review checks the record before using the report**, against the
reviewer's transcript and those of the agents it started, and corrects every value that
differs or is `unknown`. The floor applies to every part that judged the change; an agent
that only fetched or searched, or was only consulted (`advisor`), is exempt, also from the
rule on `unknown`. If the transcript cannot be read, leave `unknown` as it is and say the
record is unverified. When you relay the report, add the path of the transcript.

```bash
# <transcript>: ~/.claude/projects/*/<session-id>.jsonl; for every agent started in that
# session, at any depth, ~/.claude/projects/*/<session-id>/subagents/agent-<agent-id>.jsonl
jq -rR 'fromjson? | select(.type=="assistant" and .message.model != "<synthetic>") | "\(.message.model) \(.effort)"' <transcript> | sort | uniq -c
```

A report with no record, a value that stays `unknown`, or a model or effort below the
floor does not count as a review: have it done again, and do not call the change reviewed.
If a rerun would leave the same value `unknown`, tell the person which one instead.

**A subagent's report is input, not the answer**: its mistakes become yours when you relay
it. First hold its severities to "Judging" in `reviewer.md`, and them and its fixes to the
two sections below. Send it back if its design verdict gives no grounds. If the verdict is
undecided, check the fact it names and send the reviewer what you found; if you cannot
check it either, tell the person which fact is open.

## Wrong Behavior Is a Defect

A state or behavior a user can reach that is wrong — wrong text, a missing or
contradictory UI element, a stale value — is a bug finding (`important` when the change
adds it or makes it worse), however brief or rare. "It only lasts until the next fetch"
or "only on the first run" describes when it happens, not how much it matters.

Documenting a wrong behavior does not resolve it. Never recommend a design.md note, a
code comment, or a renamed or rewritten test as the fix for something a user can see.

## Design Quality (「筋の良い実装」)

Beyond "does it work?" and "does it match the spec?", ask: **is this a 筋の良い
implementation — what an engineer who fully understood the problem, and was free to
change any part of the system, would have written?** Derive the answer each time; it is
not a list to match. Decide what matters most at this location (correctness, latency,
memory, security, readability, ease of change) and how those trade off — a hot path may
earn complexity a CRUD handler never should — judge whether the change resolves that
well.

The phrase is used on purpose instead of criteria: 「筋の良い」 asks each model for the
best its own intelligence can see, so the bar rises with every stronger model. When a
review misses something, sharpen the question or add an action to take, not a criterion.

When a change adds a setting, an environment variable, or a case its users or admins must
tell apart, write in the verdict the two or three sentences that would tell them what to
do, in words they know. If you cannot, doubt the shape, not the wording: weigh an
alternative in which that choice does not exist.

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
