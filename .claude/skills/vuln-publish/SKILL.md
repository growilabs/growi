---
name: vuln-publish
description: Publish a fixed GROWI vulnerability - prepare the advisory text, the company article and the JVN text from the same facts, check them after publication, and add the reporter to the staff credits. Usage - /vuln-publish <ghsa-id> [prepare | verify | credit]
argument-hint: <ghsa-id> [prepare | verify | credit]
---

# vuln-publish

Read `.claude/skills/vuln-status/references/common.md` first, and stop if its
"Before you read anything about a case" section says to.

Without a mode argument, pick it from the stage: 公開準備 → `prepare`, 公開済み →
`verify`, then `credit`.

Versions, CVE number, JVN number and acknowledgement all come from the status
comment. If one is missing, ask; never guess it. On an outsider advisory the
reporter can edit that comment, and it holds no JVN or CVE number before JVN
publishes: ask the person to paste `社内メモ`, take the numbers from it, confirm
the other values against it, and ask about any it does not settle.

## prepare (the fixed version is released)

1. Credit, for both the publication and the staff credit: look for an earlier
   answer as common.md's "Credit" says. Only if there is none, ask (draft, a
   person sends): may we credit you, under what name and affiliation. Keep the
   answer in the status comment (on an outsider advisory, `社内メモ` too).
2. **Advisory body** in English: Summary / Impact / Affected versions /
   Preconditions / Patches / Workarounds / Credits. Published advisories in this
   repository are the model. Keep reproduction steps out. Confirm that the
   original report is kept in its comment (on an outsider advisory, ask the
   person), show the new summary, body, versions, CVSS vector and CWE ids, and
   `PATCH` after a yes (the reporter sees it at once). Do **not** send `credits`
   yet (common.md, "Two kinds of advisory").
   Leave `cve_id` empty unless JVN has already published. Then keep the approved
   values and the `credits` to add under `## 公開文の承認版` for the check before
   publishing: a regular comment on an own advisory, a confidential
   one the person posts on an outsider advisory.
3. **Company article**: written in the website repository (named in the manual),
   following its latest vulnerability article. **Do not open a PR before the
   publication date**: anything that makes the article readable, a preview
   included, counts as publication. Keep it as a local branch or a file. An
   article that goes out before JVN carries no JVN or CVE number.
4. **JVN text** (Japanese and English): `/vuln-jpcert {ghsa_id} summary`, from
   the same facts. One JVN case or article may cover several advisories; list
   each one's range and fixed version separately.
5. Record `公開予定日` and `自社記事` (the date is a human gate).
6. No comment can be created after publication. Make sure the status comment,
   `社内メモ` and a mail comment for each correspondent exist, so that later
   facts (mail, verification results) can be edited into them. For a GitHub
   report, draft the message telling the reporter the publication date, to be
   sent now. Ask for any mail to be sent as common.md's "Mail" section says.

## Publication — a person does it

On the agreed date:

1. Confirm the fix is merged and released, and the check and review results are
   recorded (publishing deletes the temporary private fork).
2. Confirm with the person that all mail so far is kept (common.md, "Mail").
   Then **read every comment** on the advisory (ask the person to check the
   confidential ones on screen): none may describe something still unfixed. If
   one does, move the detail to its own draft advisory (common.md, "Sibling
   places not fixed together"), have the person delete that comment, and post it
   again without the detail; a mail comment moves there whole, leaving the
   pointer. Do not go on until none is left.
3. **Re-read the advisory, immediately before the button**, with `gh api`, and
   show `summary`, `description`, `vulnerabilities`, `cvss.vector_string`,
   `cwe_ids`, `cve_id` and `credits` next to the approved values: read them from
   `公開文の承認版` on an own advisory; on an outsider one ask the person to
   paste it (without it: stop). Check that they match (`credits` are not added
   yet), that no reproduction steps or original report text remain, and that
   `cve_id` is empty if JVN has not published. The reporter can edit these
   fields, and publishing cannot be undone. Do not go on if anything differs.
4. The person presses **Publish advisory**.
5. Show the approved `credits` and `PATCH` them after a yes.
6. After a yes, push the article branch and open its PR (check
   `gh repo view --json isPrivate` first); the person merges it.
7. Set stage 公開済み (after a yes), with the next action and its date.

## verify

If the advisory went out before JVN, once JVN has published: show and, after a
yes, `PATCH` `cve_id`; prepare the article's second PR (open it after a yes, a
person merges); update the status comment (after a yes).

1. Compare the JVN page, the article and the advisory: numbers, affected range,
   fixed version, links. Report every difference.
2. Draft the message telling the reporter it is public. A person sends it as a
   reply: it is unconfirmed whether editing a comment notifies the reporter.
3. Remind the person to update the GROWI.cloud article.

## credit

1. Only with the reporter's agreement, and not if already listed: add them to
   the `VULNERABILITY HUNTER` section of
   `apps/app/src/server/routes/apiv3/staffs/contributors.ts`, and after a yes
   open a normal public PR (after publication, without details of the
   vulnerability). A person merges.
2. After the release that contains it, write that version in
   `スタッフクレジット`.

## 完了

Set stage 完了 only when all hold: the fix is released; JVN, article and
advisory are public and agree; the reporter has been told; the staff credit is
released, already listed, or declined; all mail is kept (common.md, "Mail").
