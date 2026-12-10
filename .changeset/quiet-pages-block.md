---
'@growi/pdf-converter': patch
---

Stop the converter from fetching what exported page HTML references outside its own job directory (local files and network URLs).

As a result, images referenced by an external URL (e.g. `![](https://example.com/image.png)`) no longer appear in exported PDFs. Images uploaded to GROWI as attachments are still rendered.
