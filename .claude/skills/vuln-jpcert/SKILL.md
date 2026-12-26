---
name: vuln-jpcert
description: Prepare what a person needs to send to JPCERT/CC or enter in the JVN portal for a GROWI vulnerability (product self-report filing and mail, other mail drafts, Japanese and English summaries, draft checks). Does not send or submit anything; can type the product self-report into the portal form when asked, and read a case or draft there after a person has confirmed its retrieval. Usage - /vuln-jpcert <ghsa-id> [task]
argument-hint: <ghsa-id> [todoke | receive | result | summary | check-draft | schedule | verify]
---

# vuln-jpcert

Read `.claude/skills/vuln-status/references/common.md` first, and stop if its
"Before you read anything about a case" section says to.

**A person sends every mail, submits every portal form and confirms every
retrieval of case information.** By default the person also logs in and pastes,
both what goes to JPCERT/CC and what came from them. Use the browser only as
`references/portal-browser.md` says: log in and fill the 自社製品届出 form when
the person asks for it, and read a case or draft after they have confirmed its
retrieval. Recipients and CC are in「GROWI 脆弱性対応マニュアル」(plus the CC in
common.md's "Mail" section); ask the person for the login ID.

Runs alongside `vuln-fix`, from acceptance until publication. Without a task
argument, read the status comment and say which task is due. With an outsider on
the advisory, read `社内メモ` too (ask the person to paste it) before saying so:
work recorded there is not proposed again.

| Task | When | Output |
|---|---|---|
| `todoke` | A report received by GitHub / mail / Slack was accepted | The 自社製品届出 text for the portal form, and the mail that follows the filing |
| `receive` | A notice arrives from JPCERT/CC | Read the notice (and the case, see below), run `/vuln-intake`, then `/vuln-triage` |
| `result` | Judgement is done | Mail draft: reproduced or not, expected fix |
| `summary` | The fixed version is decided | ステータス and サマリ, Japanese and English (registered separately) |
| `check-draft` | JPCERT/CC's advisory draft arrives | List of differences from the GitHub advisory |
| `schedule` | Around the fix release | Mail draft to agree the publication date (human gate) |
| `verify` | Publication day | Check of the JVN page: numbers, affected range, fixed version |

The fields to fill, how they are sent and the checks before sending are in
`references/manual-transport.md`; the browser-assisted filing is in
`references/portal-browser.md`.

For `receive` and `check-draft`, take JPCERT/CC's text from what the person
pastes, from the mail that arrived, or from the portal tab after the person has
passed the confirmation ("Reading a case or draft" in
`references/portal-browser.md`). common.md's "Information from JPCERT/CC" says
where it may be written.

After a person reports an item as sent, record it (`自社製品届出`,
`JVN ポータル`, `JVN 番号 / CVE 番号`, `公開予定日`) and update the next action: in
the status comment on an own advisory. On an outsider one, until JVN has
published, the numbers and everything about JPCERT/CC go only in `社内メモ`
(write the text; the person adds it to the confidential comment); only
`公開予定日` and the next action go in the status comment.

Every mail sent or received and every document from the portal is kept as
common.md's "Mail" section says, under `## JPCERT/CC とのやりとり`. Get the text of
what was sent or received from the person, the mail or the portal tab as above.
A file itself (the draft PDF, a mail attachment) is kept as common.md's "Never
attach files to an advisory" says.

Use the CVE number JPCERT/CC assigns ("CVE and JVN numbers" in common.md).
Ask for a mail to be sent as common.md's "Mail" section says.
