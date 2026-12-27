---
'@growi/pdf-converter': patch
---

Fix the server failing to start with `ERR_MODULE_NOT_FOUND` in 1.2.1. A failed startup now also exits with a non-zero status.
