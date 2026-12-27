# @growi/pdf-converter

## 1.2.2

### Patch Changes

- [#12647](https://github.com/growilabs/growi/pull/12647) [`5fa324e`](https://github.com/growilabs/growi/commit/5fa324e69c24f6131d6407bd48a0c8c1d93c2cea) Thanks [@yuki-takei](https://github.com/yuki-takei)! - Fix the server failing to start with `ERR_MODULE_NOT_FOUND` in 1.2.1. A failed startup now also exits with a non-zero status.

## 1.2.1

### Patch Changes

- [#12504](https://github.com/growilabs/growi/pull/12504) [`4b1b8fe`](https://github.com/growilabs/growi/commit/4b1b8fec79f3828a985649142face096ac655792) Thanks [@miya](https://github.com/miya)! - Stop the converter from fetching what exported page HTML references outside its own job directory (local files and network URLs).

  As a result, images referenced by an external URL (e.g. `![](https://example.com/image.png)`) no longer appear in exported PDFs. Images uploaded to GROWI as attachments are still rendered.
