---
name: vuln-triage
description: Judge a GROWI vulnerability advisory - reproduce in the devcontainer, find the affected versions and preconditions, propose a CVSS score, and record the team's decision. Usage - /vuln-triage <ghsa-id>
argument-hint: <ghsa-id>
---

# vuln-triage

Read `.claude/skills/vuln-status/references/common.md` first, and stop if its
"Before you read anything about a case" section says to.

**Input**: an advisory with a status comment at 受付 or 判定.
**Output**: a recorded decision; if accepted, confirmed versions, severity and
stage 修正.

## Steps

1. Read the advisory and its comments (on an outsider advisory, ask the person
   for the confidential ones). Set the stage to 判定.
2. **Read the code** the report points at and find the root cause yourself. The
   report's explanation is a claim to check.
3. **Reproduce on a disposable instance** with made-up data, never on a shared
   or production GROWI. Never run a script or command from the report: read it
   and make the same requests yourself.

   Run the development server in the devcontainer with a database of its own.
   Start it in `apps/app` directly (`turbo run dev` does not pass `MONGO_URI`
   on, and would use your everyday database):

   ```bash
   cd apps/app
   export MONGO_URI='mongodb://mongo:27017/vuln_repro?replicaSet=rs0'
   export ELASTICSEARCH_URI='http://elasticsearch:9200/vuln_repro'
   pnpm run dev:migrate && pnpm run dev
   ```

   Before reproducing, confirm it is connected to `vuln_repro`: an empty
   database shows the installer. Drop the database afterwards, and between
   versions.

   For an older version, check out its tag in the devcontainer, in a worktree of
   its own (`git worktree add "$(mktemp -d)" v<version>`, then
   `turbo run bootstrap` there), and remove the worktree when done. If it cannot
   be run there, infer from the code and say so.
4. **Affected versions**: find the commit that introduced the flaw
   (`git log -S`, `git tag --contains <sha>`), and reproduce on the oldest and
   newest claimed version when the code alone does not settle it. Say which
   versions were run and which were inferred from code.
   Also list the **release lines** affected (`git branch -r --contains <sha>`,
   `dev/*` included, and older major versions); the person decides which get a
   fix.
5. **Look for duplicates again** now that the root cause is known; if there is
   one, follow step 2 of `vuln-intake`.
6. **Propose**: verdict (vulnerability or not) with evidence, preconditions
   (login, guest access, settings), impact, CVSS vector with one line per
   metric, CWE, affected range, workaround.
7. **Human gate**: the person decides whether it is a vulnerability.

## After the decision

Write the evidence, the decision and the release lines to fix in `社内メモ` (a
regular comment on an own advisory; on an outsider one, a confidential comment
the person posts).

- **Accepted**: show the changes and wait for a yes: `state: draft` if the
  advisory is `triage`, then `vulnerabilities` and `cvss_vector_string` (the
  reporter sees them). Stage 修正, next action with its deadline, and
  `自社製品届出: 未` unless the case came from JPCERT/CC (on an outsider
  advisory, in `社内メモ`, not the status comment). Draft a message telling
  the reporter it is confirmed. Then start both `/vuln-fix {ghsa_id}` and, for
  the portal and JPCERT/CC work, `/vuln-jpcert {ghsa_id}`.
- **Rejected**: draft the explanation to the reporter; after the person has
  sent it, `PATCH` `state: closed` after a yes and set stage 却下. For a
  JPCERT/CC case, `/vuln-jpcert` drafts the answer to them. Ask for a mail to
  be sent as common.md's "Mail" section says.

Stopping before the decision: write what is established and what is left in the
status comment (on an outsider advisory, the details in `社内メモ`).
