---
name: vuln-jpcert
description: Prepare what a person needs to send to JPCERT/CC or enter in the JVN portal for a GROWI vulnerability (product self-report mail, other mail drafts, Japanese and English summaries, draft checks). Does not send or operate the browser. Usage - /vuln-jpcert <ghsa-id> [task]
argument-hint: <ghsa-id> [todoke | receive | result | summary | check-draft | schedule | verify]
---

# vuln-jpcert

Read `.claude/skills/vuln-status/references/common.md` first, and stop if a
conversation-recording plugin is active ("Before you read anything about a
case").

**This skill only prepares text and checklists.** A person sends every mail,
logs in, and pastes into the portal. Do not send mail, or log in to or drive the
JVN portal. Recipients and CC are in「GROWI 脆弱性対応マニュアル」; ask the person
for the login ID.

Runs alongside `vuln-fix`, from acceptance until publication. Without a task
argument, read the status comment and say which task is due. With an outsider on
the advisory, read `社内メモ` too (ask the person to paste it) before saying so:
work recorded there is not proposed again.

| Task | When | Output |
|---|---|---|
| `todoke` | A report received by GitHub / mail / Slack was accepted | The 自社製品届出 mail to JPCERT/CC, with every item |
| `receive` | A notice arrives from JPCERT/CC | Run `/vuln-intake`, then `/vuln-triage` |
| `result` | Judgement is done | Mail draft: reproduced or not, expected fix |
| `summary` | The fixed version is decided | ステータス and サマリ, Japanese and English (registered separately) |
| `check-draft` | JPCERT/CC's advisory draft arrives | List of differences from the GitHub advisory |
| `schedule` | Around the fix release | Mail draft to agree the publication date (human gate) |
| `verify` | Publication day | Check of the JVN page: numbers, affected range, fixed version |

The fields to fill, how they are sent and the checks before sending are in
`references/manual-transport.md`.

After a person reports an item as sent, record it (`自社製品届出`,
`JVN ポータル`, `JVN 番号 / CVE 番号`, `公開予定日`) and update the next action: in
the status comment on an own advisory. On an outsider one, until JVN has
published, the numbers and everything about JPCERT/CC go only in `社内メモ`
(write the text; the person adds it to the confidential comment); only
`公開予定日` and the next action go in the status comment. Every mail sent or
received and every document from the portal is kept **verbatim** under
`## JPCERT/CC とのやりとり` (common.md, "Where things go") — but only once the
check in common.md has passed; until then record the JVN number, date and fact
of the exchange. After publication, edit an existing comment, after a yes;
create none.

Use the CVE number JPCERT/CC assigns ("CVE and JVN numbers" in common.md).
