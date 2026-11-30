# Research & Design Decisions

---

## Summary

- **Feature**: `password-hash-upgrade`
- **Discovery Scope**: Extension / Complex Integration (modification of an existing authentication system with a wide security impact surface)
- **Key Findings**:
  - The current implementation is `SHA-256(PASSWORD_SEED + plaintext)` — no per-user salt. It is a target of CodeQL `js/insufficient-password-hash` (CWE-916)
  - `node:crypto`'s scrypt is built into Node (OpenSSL) — zero new dependencies, no native build required on Alpine, and memory-hard. `argon2` (native binding) has known compatibility problems on Alpine (GitHub issues #223, #302, #402, #413). `bcryptjs` (Pure JS) is also Alpine-compatible but adds a third-party dependency and is not memory-hard → **adopt scrypt**
  - The User model is JavaScript (`.js`), and four or more methods call `generatePassword()`. The scrypt migration makes all of those methods async
  - `findUserByEmailAndPassword()` searches the DB by password hash (`{ email, password: hashedHash }`), and after migrating to scrypt (non-deterministic due to the salt) this pattern is no longer usable

---

## Research Log

### Selecting the password hashing algorithm

- **Context**: Selecting a library for migrating SHA-256 → an adaptive KDF
- **Sources Consulted**:
  - [npm-compare: argon2 vs bcrypt vs bcryptjs](https://npm-compare.com/argon2,bcrypt,bcrypt-nodejs,bcryptjs)
  - [node-argon2 Alpine issue #402](https://github.com/ranisalt/node-argon2/issues/402)
  - [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- **Findings**:
  - `node:crypto` scrypt: built into Node (OpenSSL), zero added dependencies, no node-gyp required, memory-hard. Ranked above bcrypt in the OWASP recommendation order
  - `bcryptjs` (Pure JS): ~3.2M weekly downloads, Alpine-compatible, no node-gyp required. However, it is a third-party dependency and is not memory-hard
  - `bcrypt` (native C++): ~1.8M weekly downloads, faster than bcryptjs but requires node-gyp / Python3
  - `argon2` (node-argon2): OWASP's most recommended algorithm, but there is an ongoing known problem where the prebuilt binaries fail on GROWI's Alpine-based Dockerfile due to a musl/glibc mismatch
- **Implications**: GROWI mainly supports Alpine-based Docker. Adopt `node:crypto` scrypt — memory-hard, requiring no native build and adding zero dependencies — to get both a simple Dockerfile and a strong KDF (bcryptjs was initially selected, but scrypt had been missed as a candidate, so it was re-evaluated and the choice was changed)

### CodeQL alert details

- **Context**: Which CodeQL rule is the target, and what determines that it is "fixed"
- **Sources Consulted**: [CodeQL: js/insufficient-password-hash](https://codeql.github.com/codeql-query-help/javascript/js-insufficient-password-hash/)
- **Findings**:
  - Query ID: `js/insufficient-password-hash`, CWE-916
  - Flagged when data flows into a password field via `crypto.createHash('sha256')`
  - Fix: replace with one of `bcrypt.hash()`, `scrypt`, `argon2.hash()`, or `pbkdf2`
- **Implications**: The alert is resolved by using `node:crypto`'s `scrypt`

### Impact surface in the User model

- **Context**: Identifying the range of code affected by replacing `generatePassword()`
- **Findings**:
  - `generatePassword(password)`: a module-scoped private function
  - Call sites: `isPasswordValid`, `setPassword`, `findUserByEmailAndPassword` (inside the DB search query), `createUserByEmailAndPasswordAndStatus`
  - `findUserByEmailAndPassword` searches the DB with `{ email, password: sha256Hash }` → after the scrypt migration this pattern is not possible (scrypt is non-deterministic due to the salt). It must be changed to fetch-then-compare
  - The User model file is `.js` (not TypeScript). The new service file is created as `.ts`

### Patterns for a downgrade safety measure

- **Context**: Login continuity if a downgrade occurs after the scrypt migration
- **Findings**:
  - Due to the nature of a one-way hash, converting scrypt → SHA-256 is impossible (unless the plaintext is known)
  - Mainstream approaches: (A) keep the old hash in a separate field + write the new hash to a new field (B) reset the password before the downgrade
  - Lesson from Magento: there was a case where an inverted-condition bug overwrote bcrypt hashes with SHA-256 (breaking the hashes of migrated users)
- **Implications**: Keeping the old hash alive in a second field (A) was investigated and rejected — see "Decision: no support for a program-only rollback". The supported procedure is (B)'s operational equivalent: restore the database backup taken before the upgrade. Each user therefore holds exactly one credential at a time

---

## Architecture Pattern Evaluation

| Option | Description | Strengths | Risks / Limitations | Assessment |
|--------|------|------|------------|------|
| **Single-field overwrite** | Overwrite the `password` field from SHA-256 → scrypt | Simple, one field | An older build reads the field and finds an unparsable value; the format cannot be told apart from the legacy one without a prefix convention | Rejected |
| **Two fields, one populated** | `password` (legacy SHA-256) + `passwordHash` (scrypt); writing one removes the other | The format is known from which field exists; the weak hash leaves the database as each user migrates; no state needs cleaning up later | Requires adding a field to the User schema; an older build cannot verify a migrated user | **Adopted** |
| **Two fields, both retained** | Keep the SHA-256 hash alongside the scrypt hash during the migration period | An older build keeps authenticating unmigrated users after a program-only rollback | A replaced password stays verifiable; needs cleanup / downgrade-prep / re-upgrade-prep scripts to manage and remove the second credential | Rejected (see the decision below) |
| **passwordHashVersion field** | Manage a version flag in a separate field | Explicit | Adds a field and redundantly manages information that the hash itself can already distinguish | Rejected (distinguishable by hash prefix) |
| **argon2id** | OWASP's top recommendation | Highest security | The native-build problem on Alpine Docker persists | Rejected (prioritize the zero-dependency scrypt) |

---

## Design Decisions

### Decision: two credential fields, only one populated at a time

- **Context**: Representing both formats during a migration that runs for as long as users keep returning
- **Alternatives Considered**:
  1. Single-field overwrite — one field holding either format, told apart by prefix
  2. Two fields, exactly one populated (adopted)
  3. Two fields both retained during the migration period — rejected, see the next decision
- **Selected Approach**: `password` holds the legacy SHA-256 hash and `passwordHash` holds the scrypt hash. Every write of one removes the other, so which field exists *is* the user's migration state
- **Rationale**: The format is determined by field presence rather than by parsing, which keeps verification and the status report simple, and the weak hash disappears per user at the moment that user migrates. Only three states exist, so no state has to be reconciled or cleaned up later
- **Trade-offs**: Requires adding the `passwordHash` field to the schema, and an older build cannot verify a user who has already migrated
- **Follow-up**: `isPasswordSet()` checks both fields, since either one means "has a password"

### Decision: no support for a program-only rollback

- **Context**: What happens when an administrator needs to run a build that predates scrypt
- **Alternatives Considered**:
  1. Retain the legacy hash during the migration period so the older build keeps working, then remove it with a cleanup script, with downgrade-prep and re-upgrade-prep scripts for the surrounding procedure
  2. Treat restoring the pre-upgrade database backup as the supported procedure (adopted)
- **Selected Approach**: Option 2. The database backup taken before the upgrade is restored; changes made after the upgrade are lost. Nothing in the code preserves a second credential for the older build
- **Rationale**: Option 1 keeps the SHA-256 hash of a password that may since have been replaced, so a password the user believes they retired stays verifiable on the older build. It also needs three lifecycle scripts, each with its own abort conditions and status scoping, in the part of the system where a defect is most expensive. Comparable products (GitLab, Confluence) document backup restore as the way back rather than maintaining dual credentials
- **Trade-offs**: If the program alone is reverted, every user who has used their local password since the upgrade must reset it. That is recoverable through `/forgot-password`; a revived leaked password is not. Accepted deliberately
- **Follow-up**: The upgrade guide has to state the backup-restore procedure and this consequence (Req 4.1); it is delivered outside this change

### Decision: Adopt scrypt (node:crypto) (changed after re-evaluation)

- **Context**: Selecting the adaptive KDF. `bcryptjs` was initially selected, but a review revealed that **Node.js's standard `crypto.scrypt` had been missed as a candidate**, so it was re-evaluated.
- **Alternatives Considered**:
  1. `node:crypto`'s **scrypt** — built into Node (OpenSSL), zero new dependencies, memory-hard, no native build required on Alpine (**adopted**)
  2. `bcryptjs` — Pure JS, Alpine-compatible, no native build. However, it adds a third-party dependency and is not memory-hard
  3. `bcrypt` (native C++) — fast but requires node-gyp / Python3 on Alpine
  4. `argon2` — OWASP's top recommendation, but the native-build compatibility problem on Alpine persists (still rejected)
- **Selected Approach**: `node:crypto`'s `scrypt`. Parameters **N=131072 (2^17), r=8, p=1 (OWASP minimum recommendation)**, keylen=64. Stored in the self-describing format `scrypt$N$r$p$salt$hash`. Verification uses `timingSafeEqual`. `maxmem` is set to ≥192MB, above the consumed memory (≈128MB) (leaving Node's default 32MB would throw)
- **Rationale**:
  - **Zero new dependencies** (built into Node), avoiding from the start the Alpine native-build problem that was the reason for giving up on argon2. No supply-chain or version-maintenance burden either
  - **memory-hard**, with higher GPU/ASIC brute-force resistance than bcrypt (also ranked above bcrypt by OWASP)
  - The goal of resolving CWE-916 can be achieved with bcrypt too, but scrypt best matches this feature's aim of "stronger without adding new dependencies"
- **Trade-offs**:
  - bcrypt's self-describing format (`$2b$…`) cannot be used, so the encoding/decomposition of salt+parameters is **implemented in-house** (a few dozen lines)
  - The OWASP minimum recommendation (N=2^17, r=8) consumes about 128MB per call, requiring `maxmem` to be raised to ≥192MB (Node's default 32MB would throw). The asynchronous `crypto.scrypt` is capped in concurrency by the libuv thread pool, so the peak is roughly "number of threads × 128MB ≈ 512MB". Factor this transient allocation into the container's memory budget (under pressure, consider the alternative N=2^16, r=8, p=2 ≈ 64MB/call) (see Security Considerations)
- **Follow-up**: Make the scrypt parameters adjustable via environment variables, and set lower-bound clamping and a `maxmem` upper bound. Rate limiting on the login endpoint is recommended

### Decision: Synthesis — separate PasswordHashService into an independent service

- **Context**: `generatePassword()` is a module-scoped private function, making direct replacement difficult
- **Selected Approach**: Create an independent service module as `src/server/service/password-hash.ts`. Injected into the User model as a dependency (`crowi.passwordHashService` or a direct import)
- **Rationale**: Separating the hashing logic from the User model improves testability. `PasswordHashService` can be unit-tested on its own. Future algorithm changes are then a one-file modification

---

## Risks & Mitigations

- **The DB search pattern of `findUserByEmailAndPassword`** — query-by-hash is impossible with the non-deterministic scrypt hash → change to the fetch-then-compare pattern. Identify and fix every place where existing code uses `{ email, password: hash }` in a query
- **Making Passport LocalStrategy async** — currently a synchronous callback. Making it async changes error handling → explicitly call done(err) in try/catch
- **scrypt memory consumption (operations)** — the OWASP minimum recommendation (N=2^17=131072, r=8) uses about 128MB per call. `maxmem` must be set to ≥192MB (Node's default 32MB would throw). The asynchronous `crypto.scrypt` is capped in concurrency by the libuv thread pool, so the peak is roughly "number of threads × 128MB ≈ 512MB". Factor this transient allocation into the container's memory budget, and under pressure either shrink `UV_THREADPOOL_SIZE` or consider the alternative N=2^16, r=8, p=2 ≈ 64MB/call. Rate limiting on the login endpoint is also recommended (scrypt does not have bcrypt's 72-byte truncation limit)
- **Legacy users not logging in for a long time** — with lazy migration alone, users who authenticate only through an external provider, who are inactive, or who never return keep their SHA-256 hash forever, and nothing removes it in bulk. `PASSWORD_SEED` and the legacy verification path therefore have no scheduled end → watch the remaining count with the status migration and the admin screen's unmigrated-user list, and handle the stragglers by asking them to log in or by resetting their password (a forced reset after a certain period is out of this scope)
- **User-enumeration timing attack (surfaced by the scrypt change)** — non-existent users return immediately, whereas existing users take tens to hundreds of ms due to the scrypt recomputation, so the response-time difference lets one infer whether a user exists. The difference is more pronounced than in the SHA-256 era. Mitigation: run a dummy scrypt comparison even when the user does not exist (within this scope, it is recommended to check whether rate limiting on the login endpoint already exists; if not, a separate task)
- **Non-constant-time comparison on the legacy SHA-256 path** — `this.password === generatePassword(password)` is not a strict constant-time comparison, but because it compares hashes rather than plaintext, the actual attack risk is extremely low. It can be fully resolved by using `crypto.timingSafeEqual` on the legacy path of `PasswordHashService.verify()` (not required)

---

## References

- [CodeQL: js/insufficient-password-hash (CWE-916)](https://codeql.github.com/codeql-query-help/javascript/js-insufficient-password-hash/)
- [bcryptjs npm](https://www.npmjs.com/package/bcryptjs)
- [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- [node-argon2 Alpine issue #402](https://github.com/ranisalt/node-argon2/issues/402)
- [Migrating from SHA to bcrypt — DevToolbox](https://www.dev-toolbox.tech/tools/bcrypt-generator/examples/bcrypt-migration-strategy)

---

## Gap Analysis: verifying integration points with existing code (scrypt version, 2026-07-17)

Verified the gaps between the requirements ↔ the existing codebase by cross-checking against the actual code (`/kiro-validate-gap`).

### Confirmed (the premises actually exist)

| Integration Point | Verification Result |
|--------|---------|
| Callers of `isPasswordValid` | 2 places, `passport.ts:285` / `personal-setting/index.js:432` (sync boolean) ✅ |
| Callers of `setPassword` | 5 methods in `user/index.js` (208/277/575/591/683) ✅ |
| `password == null` substitute check | `login.js:145` / `personal-setting:702` / `user-activation.ts:278` ✅ |
| `findUserByEmailAndPassword` | definition only, zero callers (dead code) ✅ |
| `omitInsecureAttributes()` | excludes only `password`/`apiToken`/`email`, does not exclude `passwordHash` ✅ (needs adding) |
| `statusDelete()` | scrubs only `password=''`, does not clear `passwordHash` ✅ (needs adding) |
| migrate-mongo | `src/migrations/` (49 files) + the `dev:migrate-mongo` script actually exist ✅ |
| `PasswordResetOrder` | the `createPasswordResetOrder(email)` static actually exists in `src/server/models/password-reset-order.ts` ✅ |
| Crowi bootstrap (standalone) | `src/server/repl.ts` uses the `new Crowi()`+`crowi.init()` pattern. Launched with `pnpm run ts-node <file>` ✅ |
| mailService | `crowi.mailService.send(...)` (used by forgot-password.js) ✅ |
| scrypt | built into `node:crypto`, zero dependencies ✅ |

### Detected gaps (to be addressed during implementation)

1. **`PasswordResetOrder` has both a Mongoose and a Prisma version**: `src/generated/prisma/models/passwordresetorders.ts` also exists, but `forgot-password.js` uses the Mongoose version (`~/server/models/password-reset-order`). This spec also standardizes on the Mongoose version for consistency (the Prisma version is not used).

### Implications
- Most of the premises actually exist, and there is no integration blocker that would prevent the scrypt migration.

---

## Gap Analysis: the codebase against the rewritten requirements (2026-11-27)

Run after `origin/master` was merged into `feat/170496-password-hash-algorithm-v8`
(939 commits), against that merged tree. Scope: what the shipped code still has to
change for the requirements as rewritten for the no-downgrade-support policy.

### Requirement-to-Asset Map

| Req | Existing asset | Status |
|---|---|---|
| 1.1–1.4 | `server/service/password-hash.ts` (scrypt, envelope, per-user salt) | Satisfied |
| 1.5 | `models/user/index.js` `setPassword` | **Constraint** — the default already retires the legacy hash, but the `keepLegacyHash` opt-out still exists (`index.js:240`) and is declared on the Passport-side type (`service/passport.ts:67`). The option has to go, not just its callers |
| 2.1 | `verifyLegacy` in `password-hash.ts` | Satisfied |
| 2.2 | `service/passport.ts:130` | **Missing** — the lazy migration still passes `{ keepLegacyHash: true }`, so the login path is the one place that leaves a user holding both formats |
| 2.3–2.5 | `verify()` branch table | Satisfied |
| 3.1 | `migrations/20260724000001-password-hash-status.js` | **Constraint** — reports four categories including `both` (lines 2, 52, 62). Dropping it also touches `bothFilter`, whose other consumers are the two scripts below |
| 3.2 | same migration | Satisfied |
| 4.1 | — | **Missing, out of boundary** — the upgrade guide is documentation delivered outside this change; no task here produces it |

### Code with no requirement behind it any more

| Asset | Note |
|---|---|
| `server/scripts/password-hash-cleanup.ts` + `.integ.ts` | Req 3.3/3.4 no longer exist |
| `server/scripts/password-hash-downgrade-prep.ts` + `.integ.ts` | Req 4.1–4.3 no longer exist |
| `server/scripts/password-hash-reupgrade-prep.ts` + `.integ.ts` | Req 4.4 no longer exists |
| `server/scripts/script-runner.ts` + `.spec.ts` | Its only consumers are the three scripts above |
| `package.json` scripts (lines 72–77) | Six entries: `password-hash:{cleanup,downgrade-prep,reupgrade-prep}` and their `:dev` counterparts |
| `bothFilter` in `models/user/password-hash-format-filters.ts` | Unreachable state once 1.5 and 2.2 land |
| `service/password-reset/send-password-reset-email.ts` | Its last consumer is downgrade-prep. Master's own `processPasswordResetRequest` now owns the reset flow (arrived with the merge) |

### Latent breakage that 1.5 / 2.2 will expose

These read `password` alone as a proxy for "has a password". They are already wrong for
any user created, reset or activated on the new build; once the login path stops keeping
the legacy hash, they become wrong for everyone who has logged in.

| Site | Effect |
|---|---|
| `routes/apiv3/security-settings/checkSetupStrategiesHasAdmin.ts:18` (`password: { $exists: true }`) | A migrated administrator is not counted, so disabling SAML/LDAP answers 405 |
| `client/components/Admin/Users/ExternalAccountTable.tsx:110` (`ea.user.password`) | Shows "unset" for migrated users. Note the response has been serialized since #11607, so the field is already always absent |
| `service/import/rescue-admins.ts:83` (`hasValue(user.password)`) | A scrypt-only administrator is not rescued. Task 2.6 covers it |

### Implementation approach options

- **Option A — one change on the integration branch.** Remove the option, the scripts and
  the `both` category together, with the dependent-site fixes. Fewest moving parts, but it
  mixes an auth-path behaviour change with a large deletion and with fixes to code that is
  already broken today, so a reviewer cannot judge them separately.
- **Option B — split by requirement.** One change per requirement (1.5, 2.2, 3.1). The
  scripts cannot be deleted until both 1.5 and 2.2 land, so B leaves the tree carrying
  scripts that operate on an unreachable state in between.
- **Option C — split by "already broken" vs "newly decided" (recommended).** First land the
  dependent-site fixes on their own, since they are a live regression independent of the
  policy change and need no spec approval (they sit inside the approved Req 2.2/2.3). Then
  remove `keepLegacyHash`, the three scripts and the `both` category as one coherent change,
  because they are all consequences of the same invariant.

### Effort and risk

| Work | Effort | Risk | Why |
|---|---|---|---|
| Dependent-site fixes | S | Low | Three call sites, one shared predicate, existing test patterns |
| Remove the option + scripts + `both` | M | Medium | Touches the authentication path; the risk is a missed consumer (`send-password-reset-email`, `script-runner`, the `package.json` entries) rather than the deletion itself |
| Status migration to three categories | S | Low | One migration file plus the shared filter module |

### Research Needed

- Resolved: `forgot-password.js` sends both the request mail and the "reset succeeded"
  mail through its own `sendPasswordResetEmail` helper; `send-password-reset-email.ts` is
  imported only by downgrade-prep (checked on `8f3d0735a7`). Task 7.1 re-checks this
  before deleting it.
- Whether any operator runbook or deployment document references the `password-hash:*`
  npm scripts, which would need a note when they are removed.
