# Manual transport: a person sends the mail and enters the portal text

This file says how text reaches JPCERT/CC when a person does it. For 自社製品届出
the AI can type the form instead (`portal-browser.md`); the text, the checks and
the mail below are the same either way.

Write each output to a file in a temporary directory, one field per heading, so
it can be copied field by field.

## 自社製品届出 (portal form, then a mail)

First the report is filed in the JVN portal (「自社製品届出」), then a mail tells
JPCERT/CC that it was filed.

Form text, one heading each:

タイトル / 概要 / 影響を受けるシステム / 詳細 / 想定される影響 / 対策方法 / 回避策 /
公開予定日 / 発見者 / CVE の採番の依頼 / ほかの調整機関 / 調整中の別件

The last five go in the form's 備考, which has no field of its own for them:
公開予定日 is the wished date and the reason for it. Set it about one week after
the date the team expects to be ready.

Mail: recipient and CC are in「GROWI 脆弱性対応マニュアル」 and common.md's "Mail"
section. The form's last screen shows no receipt number, so say that the report
was filed (date and タイトル) and ask for the number. If other cases of ours are
being coordinated, say that this is a separate one from those numbers.

## ステータス・サマリ (portal)

Japanese and English are two separate registrations. Same facts in both.

## What comes from JPCERT/CC

The person may paste it or point to the mail, and the AI reads it (common.md,
"Information from JPCERT/CC"). Reading a case in the portal through the browser
is in `portal-browser.md`.

## Checks before the person sends

- [ ] Affected range and fixed version equal the GitHub advisory's
- [ ] No reporter name or affiliation the reporter did not agree to
- [ ] No reproduction script or internal address
- [ ] Submission is pressed by the person

On this manual route the person logs in themselves. Never retry a login
automatically.
