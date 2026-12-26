# The JVN portal in the browser: the AI types and reads, a person decides

An alternative to the person pasting text (`manual-transport.md`), in the JVN
vendor portal (https://form.jvn.jp). It covers filing a 自社製品届出 (when the
person asks for it) and reading a case or draft that JPCERT/CC sent. ステータス
and サマリ are still pasted by a person.

For a filing, the text, its headings, the checks and the mail that follows the filing are the
ones in `manual-transport.md`.

## Who does what

- **AI**: logs in (only when the person asks for it), fills the fields, compares
  the page with the source text, and reads a case and its draft PDF after the
  person has confirmed their retrieval.
- **Person**: answers the screen that asks whether to retrieve case information,
  checks the filled form, presses「確認する」, and submits.

Press no button other than the two on the login screen; moving between pages
with menus and links is fine. Never press「確認する」「登録」「送信」「更新」
「削除」or anything else that sends or changes data, and never answer the
question whether to retrieve case information.

## Screens you may open

The registration agreement for JPCERT/CC's product developer list
([公開の PDF](https://www.jpcert.or.jp/vh/RegistrationAgreement20210802.pdf))
says in 5.1 that confidential information received in this work is not disclosed
to third parties, and in 5.4 の 2 that a developer who entrusts its handling to
an outside party discloses it through JPCERT/CC. Because of these, retrieving
case information is a person's step: the portal asks whether to retrieve it, and
the person answers.

- **Open**: the login screen, the 自社製品届出 input screen and its confirmation
  screen, and the way to the case you need.
- **Read after the person has confirmed**: that case's details and its
  unpublished JVN draft (PDF). Do not browse or capture other cases.

The wording and layout of that question are not recorded here, because no one
has described them yet. When a screen may be it, press nothing and ask.

## Reading a case or draft (`receive`, `check-draft`)

1. Log in as below if no tab is logged in.
2. Ask the person to open the case in that browser and pass the confirmation.
3. Wait until they say it is done. Then read what the tab shows for that case,
   including the draft PDF. If the question appears again, stop and ask again.
4. Write what you read only to the places common.md's "Information from
   JPCERT/CC" allows. A downloaded draft PDF is stored as it says there, not
   left in the temporary directory.

## Before filing

- Check that the same case is not already being coordinated with JPCERT/CC: the
  advisories (status comment, `社内メモ`) and the mail. If another case of ours is
  being coordinated, say under 調整中の別件 (and in the mail) that this one is
  separate from it; write its number there so JPCERT/CC can tell them apart.
- Write the text in a `mktemp -d` directory, one `### <heading>` per field, with
  the headings listed in `manual-transport.md`. Write なし where there is nothing
  to say.
- 届出者情報 may be typed by the AI too. Read 組織名, 氏名,
  電子メールアドレス, TEL and FAX from the person's local settings (outside the
  repository), or ask for them. Do not store any of them in the repository. Leave
  a field empty when there is nothing for it (never なし here).
  - 組織名 is the company under which GROWI is registered as a product, which may
    not be the employer of the person filing. Do not assume it: check with the
    person in charge or the manual.
  - The address is the mailing list for vulnerabilities, so that JPCERT/CC's
    messages arrive whoever is away.
- Show the exact text and wait for a yes **before typing it into the page**
  (common.md, "Stop and wait for a yes").

## Log in

The person may log in themselves instead. An AI doing these steps has not been
tried yet: tell the person when you are the first.

1. Look for a portal tab that is already open. If it is logged in, use it: the
   session stays up after a submission, so a further filing needs no new login.
   If it holds a half-filled form, **do not start a new login**; ask the person.
2. Ask the person for the login ID (an address that receives JPCERT/CC's mail).
   Enter it in the upper field and press「パスワード発行」**once**. Note the time.
3. A password valid for 60 minutes arrives by mail. Search for it
   (`subject:パスワード発行 newer_than:1h`) and read **only the one that arrived
   after you pressed the button**.
4. Enter the ID and the password in the lower fields and press「ログイン」.
5. If anything fails, do not try again. Hand it to the person.

Never write the password to a file, a comment, a note, agent-memory or a brief
for another agent. Pass it to the browser through standard input if the tool can.

## The filing screen

Menu「自社製品届出」(`/notification/new`). Check that the screen still matches
this table before filling.

| Screen | Heading in the text |
|---|---|
| 届出者情報: 組織名、氏名 (required)、電子メールアドレス (required)、TEL、FAX | from the person, not part of the filing text |
| タイトル (up to 255 characters) | タイトル |
| 概要 | 概要 |
| 影響を受けるシステム | 影響を受けるシステム |
| 詳細情報 | 詳細 |
| 想定される影響 | 想定される影響 |
| 添付 (one zip) | (none) |
| 対策: パッチ / バージョンアップ / その他 (checkboxes) and 補足説明 | 対策方法 (補足説明) |
| 回避策: あり / なし and 補足説明 | 回避策 (補足説明) |
| 公開予定日時 (year to minute, pickers) | (none; the wish and reason go in 備考) |
| 連絡の暗号化: 希望する / しない (希望する needs a public key in 備考) | (none) |
| 備考 | 公開予定日、発見者、CVE の採番の依頼、ほかの調整機関、調整中の別件 |

- 公開予定日時 is not required. While no date is decided, or to ask for the
  earliest one, leave the pickers empty and write the wish under 公開予定日.
- The screen says to allow about a week before publication, and that JPCERT/CC
  may adjust the wording to match what is already public.
- No field has a `maxlength` attribute, so the browser does not stop a long
  title.

Set the checkboxes, choices and date pickers to what the text says, and tell the
person what you chose.

## Fill and compare

Browser tools differ (the Orca browser, Claude in Chrome, and others). With any
of them: fill the fields, then **read every value back from the page** and
compare it with the source text character for character. Input can fail while
the person is typing in the same browser: wait, retry, and then compare every
field again. A screenshot is not a
comparison. Report every field that differs and every heading that has no field.

### With the Orca browser

`scripts/portal.mjs` does the filling and the comparison. It is written for the
`orca` CLI and does not work with other tools. It runs only on the filing screen
or on a form served from `localhost` / `127.0.0.1` (for practice).

```bash
S=.claude/skills/vuln-jpcert/scripts
node $S/portal.mjs fields "$dir/filing.md"    # headings and character counts
orca browser tab list                          # page id of the portal tab
node $S/portal.mjs fill <pageId> https://form.jvn.jp/notification/new "$dir/filing.md" $S/filing-map.json
node $S/portal.mjs fill <pageId> https://form.jvn.jp/notification/new "$dir/applicant.md" $S/applicant-map.json
```

`applicant-map.json` has no FAX: fill a FAX number separately and read it back.
Without a TEL, use a temporary copy of that map without the TEL line.

`verify` with the same arguments compares without filling; run it again if a
person has edited the page. Each file must contain exactly the headings of its
map. **OK on every line covers only those text fields**: check the checkboxes,
choices, date pickers and the attachment separately.

## Hand over and afterwards

1. Report「入力済み、未送信」, and ask the person to check the screen and press
   「確認する」. Compare the
   confirmation screen with the source text too, then the person submits.
2. The last screen says only「送信しました。」. **No receipt number is shown**, so
   the person sends the mail in `manual-transport.md` next, and the reply gives
   the number.
3. If the URL changes unexpectedly, the login screen returns or an error
   appears, stop and say so. After a failure that follows a submission, do not
   fill the form again until the person has confirmed whether it arrived: a
   second try can file it twice.
4. Do not record the report as filed until the person says they sent it. Then
   delete the temporary directory and record it as `SKILL.md` says.
