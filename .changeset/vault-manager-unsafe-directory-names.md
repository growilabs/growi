---
'@growi/vault-manager': patch
---

A page under a directory named `.git` (or another name git refuses to read, such as `git~1` or `.`) no longer makes its whole namespace unreadable. Such directory names are now written with a leading `_`, the same way Windows reserved names are; page files themselves keep their names. A namespace that already holds such a directory stays unreadable until the Vault is rebuilt from the admin page.
