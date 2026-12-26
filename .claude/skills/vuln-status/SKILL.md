---
name: vuln-status
description: List all GROWI security advisories with their stage, and find stalled cases and inconsistencies. Read-only. Usage - /vuln-status [--stale-days=N]
argument-hint: "[--stale-days=14]"
---

# vuln-status

Read `references/common.md` in this skill's directory first, and stop if its
"Before you read anything about a case" section says to: the list contains
undisclosed titles.
**This skill writes nothing to GitHub.**

```bash
node bin/vuln/scripts/list-advisories.ts [--stale-days 14]
```

It prints JSON: one row per advisory (all states) with its status comment
fields and `findings`:

| Finding | Meaning |
|---|---|
| `status-not-found` | Open advisory without a status comment: not posted yet, or your account cannot read it (comments then come back empty). Do not post one on this alone |
| `comments-unavailable` | Reading comments failed |
| `no-due-date` | Unfinished case with no `期限 YYYY-MM-DD` in `次の作業と期限` |
| `overdue` | That date has passed (Japan time) |
| `stale` | Unfinished and not updated for `--stale-days` days |
| `state-stage-mismatch` | Advisory state and 段階 disagree |
| `published-without-cve` / `published-without-fixed-version` | Published but the field is empty |

Unfinished means the stage is not 完了 or 却下 (without a status comment: the
advisory is `triage` or `draft`). Published advisories without a status comment
predate this flow: only a missing fixed version is reported for them.
`published-without-cve` is expected while
the advisory is out and JVN is not. A rejected or withdrawn case can be a
legitimate exception; say so rather than calling it an error.

## Report

If `mayBeIncomplete` is true, say first that unpublished cases may be missing
from the list: the account is not a repository admin (a security manager does
see all of them, which the script cannot detect).

In the user's language: cases needing action first (overdue, mismatch, stale,
no date), then a table of open cases (id, stage, owner, next action and date),
then one line for the closed and published counts. Titles of unpublished
advisories are undisclosed information: show this only to the user, never in a
public or shared channel. In a scheduled run, print the report and end.

To check a published case against JVN and the article, use
`/vuln-publish <ghsa-id> verify`.
