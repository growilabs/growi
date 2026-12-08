---
'@growi/core': minor
---

Add `envVarType` to `ConfigDefinition` so that a config can tell the loader how to parse its environment variable, and make `defineConfig` require it when `typeof defaultValue` would pick the wrong parser (a non-string config with an `undefined` default, or a string config with a `null` default)
