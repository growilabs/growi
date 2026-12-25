# Manual transport: a person sends the mail and enters the portal text

This file is the only place that says *how* text reaches JPCERT/CC. When a
browser-assisted step is added later, it goes in a sibling file and the text
preparation in `SKILL.md` stays as it is.

Write each output to a file in a temporary directory, one field per heading, so
it can be copied field by field.

## 自社製品届出 (mail to JPCERT/CC)

Recipient and CC: see「GROWI 脆弱性対応マニュアル」 and common.md's "Mail" section.
Body items:

タイトル / 概要 / 影響を受けるシステム / 詳細 / 想定される影響 / 対策方法 / 回避策 /
公開予定日

Set 公開予定日 about one week after the date the team expects to be ready.

## ステータス・サマリ (portal)

Japanese and English are two separate registrations. Same facts in both.

## Checks before the person sends

- [ ] Affected range and fixed version equal the GitHub advisory's
- [ ] No reporter name or affiliation the reporter did not agree to
- [ ] No reproduction script or internal address
- [ ] Submission is pressed by the person

The person logs in themselves. Never retry a login automatically.
