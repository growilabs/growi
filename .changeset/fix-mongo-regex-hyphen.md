---
'@growi/core': patch
---

Make path-prefix queries faster for page paths that contain `-`: `escapeStringForMongoRegex` no longer escapes `-`, so MongoDB can use the full literal prefix of the anchored regex as an index range instead of scanning every key under the part before the first `-`.
