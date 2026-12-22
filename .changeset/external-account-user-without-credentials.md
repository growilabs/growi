---
'@growi/core': patch
---

`IAdminExternalAccount['user']` no longer has `password` and `apiToken`, and `email` is present only when the user publishes it. Use the new `isPasswordSet` to tell whether the user has a password.
