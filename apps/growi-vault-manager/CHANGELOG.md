# @growi/vault-manager

## 1.2.1

### Patch Changes

- [#12514](https://github.com/growilabs/growi/pull/12514) [`e7e5f0b`](https://github.com/growilabs/growi/commit/e7e5f0b13492022b84c887fe810d5d7314f3c22f) Thanks [@yuki-takei](https://github.com/yuki-takei)! - A page under a directory named `.git` (or another name git refuses to read, such as `git~1` or `.`) no longer makes its whole namespace unreadable. Such directory names are now written with a leading `_`, the same way Windows reserved names are; page files themselves keep their names. A namespace that already holds such a directory stays unreadable until the Vault is rebuilt from the admin page.

- Updated dependencies [[`c533882`](https://github.com/growilabs/growi/commit/c533882a07ada38c757ec8f5669f886ba605489e), [`d7ca0e2`](https://github.com/growilabs/growi/commit/d7ca0e234c4423a72f4620c8feac21f08575033a)]:
  - @growi/core@3.4.3

## 1.2.0

### Minor Changes

- [#12510](https://github.com/growilabs/growi/pull/12510) [`b300354`](https://github.com/growilabs/growi/commit/b3003549268b1f7a2f23a9afd16ecb0fbed13aca) Thanks [@yuki-takei](https://github.com/yuki-takei)! - vault-manager no longer runs out of memory or slows to minutes per instruction while it applies a large bootstrap. Trees are read through a long-lived `git cat-file --batch` process instead of loading whole pack files into memory, each bulk-upsert writes every changed directory once and one at a time, and revision bodies are streamed. The V8 heap is now limited to 25% of the container's memory limit unless `V8_MAX_HEAP_SIZE` (MB) is set; give the container 512Mi or more.

### Patch Changes

- Updated dependencies [[`378b0bc`](https://github.com/growilabs/growi/commit/378b0bcc8fab3d243fd7416d505bdacc50309af8)]:
  - @growi/core@3.4.2

## 1.1.10

### Patch Changes

- Updated dependencies [[`a1a0d0c`](https://github.com/growilabs/growi/commit/a1a0d0c4d9fb446333f236dfb963162e0739b6e1)]:
  - @growi/core@3.4.1

## 1.1.9

### Patch Changes

- Updated dependencies [[`458db47`](https://github.com/growilabs/growi/commit/458db47a8473744df77aaf0a9c9edff6d1a2d6b5)]:
  - @growi/core@3.4.0

## 1.1.8

### Patch Changes

- Updated dependencies [[`040283f`](https://github.com/growilabs/growi/commit/040283f82a22cf8622f635434d818654b529fe5d)]:
  - @growi/core@3.3.0

## 1.1.7

### Patch Changes

- Updated dependencies [[`c1ebe52`](https://github.com/growilabs/growi/commit/c1ebe5235a58296d4e55ea03b8348d870dcac00c)]:
  - @growi/core@3.2.0

## 1.1.6

### Patch Changes

- Updated dependencies [[`2f37b50`](https://github.com/growilabs/growi/commit/2f37b50bfbdc475db2c8644a545e57881b909863)]:
  - @growi/core@3.1.3

## 1.1.5

### Patch Changes

- Updated dependencies [[`c0e2f63`](https://github.com/growilabs/growi/commit/c0e2f63b0d5c5993362ee74a8a4b21873900494f)]:
  - @growi/core@3.1.2

## 1.1.4

### Patch Changes

- Updated dependencies [[`7d3c061`](https://github.com/growilabs/growi/commit/7d3c06199d8267bcf651b167b3bfbcdc6752d02d)]:
  - @growi/core@3.1.1

## 1.1.3

### Patch Changes

- Updated dependencies [[`e50350f`](https://github.com/growilabs/growi/commit/e50350fc349e14ff6f8984d753676e62bac73920)]:
  - @growi/core@3.1.0

## 1.1.2

### Patch Changes

- Updated dependencies [[`fd3a693`](https://github.com/growilabs/growi/commit/fd3a69339f65a4062fab8852b02e8a5c7110f751)]:
  - @growi/core@3.0.1

## 1.1.1

### Patch Changes

- Updated dependencies [[`211f493`](https://github.com/growilabs/growi/commit/211f49330240ecac27442790416ab20e5ea4e2ab)]:
  - @growi/core@3.0.0

## 1.1.0

### Minor Changes

- A clone can now be made smaller. `git clone --filter=sparse:oid=<published spec>` makes the server apply a published sparse-checkout pattern set before it builds the pack, so the excluded page bodies are never sent — measured 6.3 MB → 4.8 MB on a 20,000-page view with a quarter of the pages under `user/`, in a single request. One pattern set is published in this release: exclude `user/`. Any other filter (`blob:none`, `blob:limit`, `tree:<n>`, `object:type`, `combine:`, or a `sparse:oid` naming some other object) is refused when the clone starts, because each of them leaves the client fetching objects by name afterwards and the server does not serve those requests. See the README for the exact commands and for the limitation that a filtered clone cannot obtain the excluded pages later.

### Patch Changes

- Objects outside the requester's view are no longer served. `GIT_NAMESPACE` scopes ref advertisement but not the shared object store, and git's own reachability check for an unadvertised request assumes the requested object is a commit — so page bodies and directory listings were handed to any authenticated client that named them by object ID, whether or not that client's view contained them. Requests are now authorised against the view ref before `git upload-pack` runs, and the work a single request can demand is bounded.
- Pages whose name maps to a tree entry longer than 255 bytes no longer break the checkout of a clone.
- The documented way to exclude `user/` from a checkout now works. The previous recipe was rejected by git (cone mode cannot express an exclusion) and left an empty working tree.

## 1.0.0

### Major Changes

- First stable release, published alongside GROWI v8.0.0. GROWI Vault is generally available: users can `git clone` a GROWI wiki and receive the pages they are allowed to read as a tree of Markdown files. The vault stays read-only in this release — `git push` is rejected, and attachments, per-page metadata and history from before the feature was enabled are not exported.

## 0.1.1

### Patch Changes

- Updated dependencies [[`659c93d`](https://github.com/growilabs/growi/commit/659c93d31d24fe90b0edc777c2e586f9efdd0195), [`e2375eb`](https://github.com/growilabs/growi/commit/e2375ebb787062ad20f4f982d94a2768fb9a3ec1)]:
  - @growi/core@2.5.0
