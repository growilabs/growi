# @growi/pdf-converter

## 1.2.1

### Patch Changes

- [#12504](https://github.com/growilabs/growi/pull/12504) [`4b1b8fe`](https://github.com/growilabs/growi/commit/4b1b8fec79f3828a985649142face096ac655792) Thanks [@miya](https://github.com/miya)! - Stop the converter from fetching what exported page HTML references outside its own job directory (local files and network URLs).

  As a result, images referenced by an external URL (e.g. `![](https://example.com/image.png)`) no longer appear in exported PDFs. Images uploaded to GROWI as attachments are still rendered.
