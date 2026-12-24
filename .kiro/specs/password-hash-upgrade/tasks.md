# Implementation Plan

> **How this lands.** Task 0.1 lands on the integration branch first, as its own pull request, so that the master merge stays out of the implementation's diff. The unchecked tasks among 0.2–7.1 then land in a single pull request against the integration branch. One window inside it cannot stay green: task 1.2 changes `verify()`'s argument list (five arguments to four) and its callers only catch up in 2.2 and 3.1, so commits between them fail. That window is the only one accepted. Task 0 keeps the rest green — 0.1 brings in master before anything else touches the files the two sides share, 0.2 fixes the two tests that already fail on the integration branch so the suite starts green, and 0.3 deletes the two-field lifecycle scripts before anything else touches the shared filters or `IUser`, so no later task drags a suite that is already known to fail. A task's own completion check runs the tests that task names; the pull request as a whole must pass. Every task from 1 onward depends on task 0, so the `_Depends_` lists below do not repeat it. Task 7.2, the repository-wide check, runs after all of them.

- [ ] 0. Prepare the integration branch
- [ ] 0.1 Merge master into the integration branch
  - The integration branch is far behind master, and master changed files this spec rewrites. Merging it first keeps every later task working against the code that ships, and keeps the conflicts as small as they will ever be
  - Resolve the conflicts in `routes/apiv3/users.js`, `routes/apiv3/users.integ.ts`, `service/passport.spec.ts`, `packages/core/src/models/serializers/user-serializer.ts` and `user-serializer.spec.ts`:
    - `users.js`: in `GET /users/external-accounts`, take master's handler — #12581 already serializes each user and sends `isPasswordSet`, which is what this spec needed for the external-account list's badge. Keep the integration branch's `serializeUserSecurely(user)` in the admin password-reset response (`PUT /users/:id/reset-password`); master still returns the raw user there, so taking master's whole file would expose the credential again
    - `user-serializer.ts`: keep both sides — master's `SerializableUser` constraint and the integration branch's `INSECURE_USER_ATTRIBUTES` / `isInsecureUserAttribute`. Task 2.4 makes the two agree
    - The test files: keep the cases from both sides; later tasks rewrite those that assert on `passwordHash`
  - Land the merge on the integration branch through its own pull request, before the pull request that carries 0.2–7.1
  - When merging `user-serializer.ts`, take master's `email?: NonNullable<U['email']>` typing and its `email != null` guard
  - Confirm that the merge commit builds (`turbo run build --filter @growi/core`) and that `pnpm run lint` passes, apart from the `users.integ.ts` type error 0.2 fixes
  - _Requirements: none (keeps the integration branch current)_
  - _Boundary: Integration branch_

- [ ] 0.2 Fix the two tests that already fail on the integration branch
  - In `routes/apiv3/g2g-transfer-migration-access.exclusive.integ.ts`, declare `setPassword` / `isPasswordValid` as async, await `setPassword`, and assert on `(await isPasswordValid(...)).isValid`; it still treats them as synchronous and fails. (A fix exists on the #12145 branch, reverted from this branch in `d0d7fbb4af`, and can be carried over)
  - Type the `/external-accounts/` fixture in `routes/apiv3/users.integ.ts` against the spied method, so `lint:typecheck` passes (the fix reverted in `d0d7fbb4af`, still on the #12145 branch as `f0f4df20c9`). Apply it to the file as merged in 0.1, which also carries #12581's cases
  - Both are unrelated to storing the credential in one field; they come first so that 0.3 and every later task start from a green suite
  - Confirm that `pnpm run lint` (including `lint:typecheck`) and the full test suite pass
  - _Requirements: none (pre-existing failures on the integration branch)_
  - _Depends: 0.1_
  - _Boundary: Integration tests_

- [ ] 0.3 Delete the downgrade-era lifecycle scripts (pure subtraction, no requirement left)
  - The `password-hash-cleanup` / `password-hash-downgrade-prep` / `password-hash-reupgrade-prep` scripts exist only to serve the program-only rollback that Requirement 4 no longer supports, and nothing else imports them. Deleting them before anything else keeps tasks 2.1–6.1 from carrying a suite that is known to fail: those scripts and their integration tests are written against the two-field model, so 2.4 (dropping `passwordHash` from `IUser`) and 4.1 (rewriting the filters as range predicates) would break them
  - Delete `server/scripts/password-hash-cleanup.ts`, `password-hash-downgrade-prep.ts`, `password-hash-reupgrade-prep.ts` and their `.integ.ts`
  - Delete `server/scripts/script-runner.ts` and its spec; `git grep` confirms the three scripts above are its only consumers
  - Remove the six `password-hash:*` entries (`cleanup` / `downgrade-prep` / `reupgrade-prep` and their `:dev` counterparts) from `apps/app/package.json`
  - Delete `service/password-reset/send-password-reset-email.ts` with its spec and its re-exports from `service/password-reset/index.ts`. Re-grep first: `createAndSendPasswordResetOrder` is reached only from downgrade-prep, and `forgot-password.js` sends its mail through `processPasswordResetRequest`, which stays
  - In `password-hash-format-filters.ts`, keep `activeUserFilter` / `nonActiveUserFilter`: `password-hash-migration-status` splits the legacy-only count into active and non-active users with them, and the #12145 branch already imports them. Only reword the parts of their comments that name the deleted scripts. Leave `bothFilter` alone: the status migration still imports it until task 4.1 (see 7.1)
  - Confirm that `git grep` finds no reference to any deleted name, and that `pnpm run lint` and the full test suite pass. 0.2 left the suite green and this task only subtracts, so a failure here means something still in use was deleted
  - _Requirements: 4.1_
  - _Depends: 0.2_
  - _Boundary: User Model_

- [ ] 1. Foundation: Building PasswordHashService (scrypt)
- [x] 1.1 Confirm that scrypt is available without any new dependencies
  - scrypt is built into `node:crypto`, so **no dependency additions to package.json are needed** (do not add `bcryptjs` / `@types/bcryptjs` either)
  - Confirm that `import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto'` resolves in TypeScript without type errors
  - Confirm the approach of promisifying the asynchronous `scrypt` for use (e.g. `util.promisify(scrypt)`)
  - _Requirements: 1.1_

- [ ] 1.2 Implement PasswordHashService
  - Implement `hash(plaintext)`: generate a salt with `randomBytes(16)` → `scrypt(plaintext, salt, 64, {N, r, p, maxmem})` → encode and return as `scrypt$N$r$p$<salt base64>$<hash base64>` (keylen=64). PASSWORD_SEED is not used
  - scrypt parameters default to **N=131072 (2^17), r=8, p=1 (OWASP minimum recommendation)**. Make them adjustable via environment variables, and **clamp anything below the floor (N=2^17) and emit a startup WARNING**
  - Explicitly set `maxmem` to **≥192MB** (N=2^17 consumes about 128MB, and with Node's default `maxmem=32MB` `scrypt` would throw, so this is mandatory). Also clamp the parameter ceiling (to prevent memory exhaustion / DoS from an extreme N)
  - Confirm that the memory consumption (about 128MB per call, peaking at ~512MB with a thread pool of 4) is factored into the container's memory budget
  - Implement `verify(plaintext, storedHash, passwordSeed, context?)`, deciding the format from the stored value alone:
    - starts with `scrypt$` → decompose it to obtain N/r/p/salt, recompute with `scrypt` → compare with `timingSafeEqual` (`needsRehash: false`)
    - (optional extension) if the stored parameters are weaker than the current default, return `needsRehash: true` (automatic rehash on parameter update. Optional extension to maintain Req 1.1 — not mandatory)
    - 64 lowercase hexadecimal characters → verify with `SHA-256(SEED + plaintext)` (`needsRehash: true`)
    - absent, `null` or `''` (password not set = normal case) → return `isValid: false`. **Do not emit a WARNING log** (this is the normal state for external-auth-only / not-yet-activated users. Req 2.5)
    - any other value, including an unparsable `scrypt$` envelope (abnormal case) → return `isValid: false` and emit a WARNING log (including the user identifier. Req 2.4). An unparsable `scrypt$` value is never retried as SHA-256
  - Export the `VerifyResult` interface (`isValid: boolean; needsRehash: boolean`)
  - Confirm that calling `hash()` returns a self-describing hash with the `scrypt$` prefix, and that `verify()` takes a single stored value
  - _Requirements: 1.1, 1.2, 1.3, 2.1, 2.3, 2.4, 2.5_
  - _Boundary: PasswordHashService_

- [ ] 1.3 Create unit tests for PasswordHashService
  - `hash()`: confirm that calling it twice with the same plaintext returns different hashes (per-user salt)
  - `hash()`: confirm that the return value starts with `scrypt$` (not a 64-character SHA-256 hex)
  - `verify()`: a `scrypt$` value → confirm `{ isValid: true, needsRehash: false }`
  - `verify()`: a 64-lowercase-hex value → confirm `{ isValid: true, needsRehash: true }`
  - `verify()`: invalid credentials → confirm `{ isValid: false }`
  - `verify()`: an absent, `null` or `''` value (password not set) → confirm `{ isValid: false }` and that **no WARNING log is emitted** (Req 2.5)
  - `verify()`: a value matching no format (an unparsable `scrypt$` envelope, uppercase hex, a non-hex string) → confirm `{ isValid: false }` and that a WARNING log is emitted (Req 2.4)
  - `verify()` (optional extension): a scrypt hash created with parameters weaker than the current default (e.g. a small N) → confirm `{ isValid: true, needsRehash: true }` (automatic rehash on parameter update)
  - Confirm that `pnpm vitest run password-hash.spec` fully PASSes
  - _Requirements: 1.1, 1.2, 1.4, 2.1, 2.2, 2.3, 2.4, 2.5_
  - _Depends: 1.2_
  - _Boundary: PasswordHashService_

- [ ] 2. Overhaul of the User model and password-related callers
- [ ] 2.1 Keep the credential in the single `password` field
  - Remove the `passwordHash` field from the Mongoose schema and from `users` in `schema.prisma`; `password` holds either format. No released build wrote `passwordHash`, so no data migration is needed. A development or test database that ran the integration branch may hold users with only `passwordHash`; they lose their credential, so recreate that database or reset those passwords
  - `isPasswordSet()` reads `password` only (a value in either format means a password is set)
  - Update the tests that build `passwordHash` fixtures (`models/user/index.spec.ts`) to put the `scrypt$` value in `password`
  - Confirm that the Mongoose schema and `schema.prisma` declare no `passwordHash`, and that `isPasswordSet()` is true for both a `scrypt$` and a 64-hex `password` (the User model's other `passwordHash` references belong to 2.2 and 2.7)
  - _Requirements: 2.2, 2.3_
  - _Boundary: User Model_

- [ ] 2.2 Make isPasswordValid, setPassword, and updatePassword async and delegate to PasswordHashService
  - Make `isPasswordValid(password)` async: call `PasswordHashService.verify(password, this.password, SEED)` and return the `VerifyResult`
  - Make `setPassword(password)` async: set `this.password = await PasswordHashService.hash(password)`, which overwrites a legacy SHA-256 value. Remove the `keepLegacyHash` option: there is no second field for anything to be kept in
  - Update all **five existing methods** that call `setPassword` to add `await` (if left un-awaited, `save()` would persist before the scrypt hash is set, making login impossible):
    - `updatePassword` (v8: setPassword call at line ~270)
    - `activateInvitedUser` (v8: line ~341) — invited-user activation. **If missing, the affected user cannot log in**
    - `resetPasswordByRandomString` (v8: line ~631)
    - `createUserByEmail` (v8: line ~647) — email-invited user creation. **If missing, the affected user cannot log in**
    - `createUserByEmailAndPasswordAndStatus` (v8: line ~739)
  - Rewrite the `setPassword` cases in `models/user/index.spec.ts` and `user.integ.ts` (the `keepLegacyHash` case goes) to assert on `password`
  - Confirm that after `setPassword()` the stored `password` starts with `scrypt$` on every path, and that all five callers work without TypeScript compilation errors
  - _Requirements: 1.1, 1.3, 1.5, 2.1, 2.2_
  - _Depends: 1.2, 2.1_
  - _Boundary: User Model_

- [x] 2.3 Remove findUserByEmailAndPassword (dead code)
  - `findUserByEmailAndPassword(email, password)` is dead code with no callers anywhere in the repository, so remove it (confirmed zero callers with `grep -rn findUserByEmailAndPassword apps/app/src packages`)
  - This method queries the DB by password hash and would be non-functional after the scrypt migration, but since it has no callers, deletion is appropriate rather than a fetch-then-compare refactor (avoids wasted implementation effort)
  - Only if a re-grep before deletion discovers a caller, refactor it to a fetch-then-compare using an `{ email }` search + `await user.isPasswordValid()`
  - Confirm that the method definition is removed and that TypeScript compilation and existing tests pass
  - _Requirements: 2.1, 2.3_
  - _Boundary: User Model_

- [ ] 2.4 Keep the serializers' omission on one shared list (@growi/core)
  - `INSECURE_USER_ATTRIBUTES` is `password` / `apiToken` / `email`, and `omitInsecureAttributes()`, `IUserSerializedSecurely` and `isInsecureUserAttribute` derive from it. Remove `passwordHash` from the list and from `IUser` in `packages/core/src/interfaces/user.ts`
  - Make master's `SerializableUser` (merged in 0.1) and the list agree: the serializer functions keep `SerializableUser` as their type constraint, every entry of `INSECURE_USER_ATTRIBUTES` is a key of `SerializableUser` (checked by the type, e.g. with `satisfies`), and `IUserSerializedSecurely` omits `InsecureUserAttribute` instead of a hand-written `'password' | 'apiToken' | 'email'`. Derive the omitted keys of `IAdminExternalAccount['user']` in `packages/core/src/interfaces/user.ts` from the same list
  - Remove `passwordHash` from the `needs` of `serializeSecurely` in `models/user/index.prisma.ts`, and from the comment above it; it keeps stripping through `isInsecureUserAttribute`
  - Rewrite `.changeset/password-hash-omit.md` (@growi/core): what this feature publishes is the shared list and `isInsecureUserAttribute`, not a new field
  - Rewrite the `passwordHash` assertions in `user-serializer.spec.ts`, `index.prisma.spec.ts`, `users.integ.ts` and `personal-setting/password-hash-auth-regression.spec.ts` (and the `g2g-transfer.spec.ts` and `features/comment/server/serializers/to-comment-list-item.spec.ts` fixtures) to assert that a `scrypt$` `password` is not serialized, and drop `passwordHash` from the comments in `personal-setting/index.js` and `users.js` that list the omitted fields
  - Confirm that the serialized user object contains no `password` whatever its format, and that `git grep -nw passwordHash -- packages/core` finds nothing
  - _Requirements: 1.1, 2.2_
  - _Depends: 2.1, 2.2_
  - _Boundary: User Model_

- [x] 2.5 Make the external caller of isPasswordValid (personal-setting) async
  - In `apps/app/src/server/routes/apiv3/personal-setting/index.js` (v8: line ~447), replace
    `if (user.isPasswordSet() && !user.isPasswordValid(oldPassword)) {` with
    `if (user.isPasswordSet() && !(await user.isPasswordValid(oldPassword)).isValid) {`
  - **CRITICAL**: because `isPasswordValid` returns a `Promise<VerifyResult>`, `!Promise` is always `false`, so old-password verification is skipped (= an authentication bypass that lets someone change to a new password without knowing the current one). Must use `await` + `.isValid` reference
  - Confirm that the handler is async and that the change is rejected when the old password is incorrect
  - _Requirements: 2.1, 2.2_
  - _Depends: 2.2_
  - _Boundary: User Model_

- [ ] 2.7 Unset the credential in statusDelete
  - `statusDelete()` (`apps/app/src/server/models/user/index.js`) unsets `password` (`this.password = undefined`) and nothing else credential-related, so a deleted user retains no credential in either format
  - Reason for using `undefined` (unset) rather than `''`: so that verify() treats it as `noPassword` (normal case) and does not wrongly fire the format-mismatch Req 2.4 WARNING
  - In `user.integ.ts`, set a `scrypt$` value in `password` before deleting, and verify that `password` is unset afterwards
  - Confirm that the deleted user document retains no `password`, and that `statusDelete()` and its test in `user.integ.ts` no longer mention `passwordHash`
  - _Requirements: 1.1, 2.2_
  - _Depends: 2.1, 2.2_
  - _Boundary: User Model_

- [ ] 2.8 Create an authentication-bypass regression test for the password-change flow
  - Confirm that the password change succeeds only when the old password is correct, and is rejected when it is incorrect / unspecified (regression prevention for task 2.5), for a user whose `password` holds a `scrypt$` value
  - Remove the regression tests that build a `passwordHash`-only user (`login-password-hash-redirect.spec.ts`, the `disassociate-ldap` case for a `passwordHash`-only user in `personal-setting/password-hash-auth-regression.spec.ts`); that user shape no longer exists. Keep the case that still blocks a user with no password and a single external account
  - Confirm that these tests fully PASS with `pnpm vitest run`
  - _Requirements: 2.1, 2.2, 2.3_
  - _Depends: 2.2, 2.5_
  - _Boundary: User Model_

- [ ] 3. Making Passport LocalStrategy async and integrating lazy migration
- [ ] 3.1 Make Passport LocalStrategy async and trigger lazy migration
  - Change or wrap `findUserByUsernameOrEmail` from callback style to Promise-based (async/await)
  - Change the LocalStrategy callback to an async function, passing all errors to `done(err)` in a try/catch
  - When `VerifyResult.needsRehash === true` (on successful legacy authentication): call the User model's `rehashPasswordIfUnchanged(password)` before returning `done(null, user)`. It takes the `password` value that was just verified, computes the scrypt hash, and writes it in **one conditional update** — `updateOne({ _id, password: <verified value> }, { $set: { password: <scrypt hash> } })` — instead of `setPassword()` + `save()`. `save()` does not check whether `password` changed during the ~100ms scrypt computation, so a password reset or change that lands in that window would be overwritten with the old password's hash
  - `rehashPasswordIfUnchanged` must not assign `this.password` on the in-memory document: `routes/login-passport.js` calls `updateLastLoginAt()`, which `save()`s the same document after the login, and a modified `password` would be written there unconditionally
  - Log the INFO "rehash succeeded" line only when the method reports that it wrote
  - When the condition does not match (the stored `password` changed after verification), write nothing and still let the login succeed: the user authenticated against the value that was current when they logged in, and the newer value is already the credential to keep. This is not a failure, so no error log
  - In the User type that `passport.ts` declares (`LocalStrategyUserDoc`), replace `setPassword` (and its `keepLegacyHash` option) and `save` with `rehashPasswordIfUnchanged`, and update `passport.spec.ts` to expect that call: the lazy migration no longer calls `setPassword`. Reword the `passport.ts` comments that say the credential migrates to a `passwordHash`
  - On a failure of the lazy migration (a scrypt error or a failed update), record an error log but still let the login succeed (it can be retried on the next login)
  - When `isValid === false`, return `done(null, false)`
  - Confirm that when a user with a SHA-256 hash logs in for the first time, the stored `password` starts with `scrypt$`
  - _Requirements: 1.5, 2.1, 2.2, 2.3_
  - _Depends: 2.2, 2.3_
  - _Boundary: Passport LocalStrategy, User Model_

- [ ] 3.2 Create integration tests for the login flow
  - Rewrite `service/passport-local-lazy-migration.integ.ts`, which asserts on `passwordHash`, against the stored `password`
  - Confirm that a legacy SHA-256 user logs in successfully and that after lazy migration the stored `password` starts with `scrypt$`
  - Confirm that a scrypt user logs in successfully and that no rehash occurs (the stored `password` is byte-for-byte unchanged)
  - Confirm that a password changed while the scrypt hash is being computed is not overwritten: a legacy user logs in with P1, and before the conditional update runs, the stored `password` is replaced with P2's hash (for example, by having the hash step write P2 first). Afterwards the stored `password` is still P2's hash, P2 authenticates, P1 does not, the P1 login itself succeeded, and the in-memory user document's `password` was not changed by the migration
  - Confirm that login fails with invalid credentials
  - Confirm that local login fails for a user with no password set (`password` absent), and that **no WARNING log is emitted** (Req 2.5)
  - Confirm that the integration tests fully PASS with `pnpm vitest run`
  - _Requirements: 1.5, 2.1, 2.2, 2.3, 2.4, 2.5_
  - _Depends: 3.1_
  - _Boundary: Passport LocalStrategy_

- [ ] 4. Implementing the status migration
- [ ] 4.1 Rewrite the Status migration script to three categories
  - Rewrite the existing `20260724000001-password-hash-status` migration (its timestamp stays: it is later than `20260721103639`, the latest migration it was written against)
  - Write the three filters in `password-hash-format-filters.ts` as range predicates on `password`, exactly as design.md specifies (not regular expressions — `password-hash-migration-status` builds a partial index on the legacy range):
    - upgradedOnly: `{ password: { $gte: 'scrypt$', $lt: 'scrypt%' } }` — migrated
    - legacyOnly: `{ password: { $gt: '', $lt: 's' } }` — not yet migrated
    - noPassword: `password` absent, `null` or `''` — password not set
  - Inside `up()`, tally the number of users in those 3 categories (no DB writes) and output the results to stdout via `logger.info`
  - Confirm that after running the migration nothing has been written to the DB and that the 3-category counts are output to logger.info
  - _Requirements: 3.1, 3.2_
  - _Depends: 2.1_
  - _Boundary: Status migration script_

- [ ] 5. Integration tests for the status migration
- [ ] 5.1 Create integration tests for the Status migration script
  - Prepare users in the 3 categories in the test DB: a `scrypt$` `password`, a 64-hex `password`, and `password` absent / `null` / `''`
  - Confirm that after running `up()` each count matches its expected value
  - Confirm that after running `up()` no user document in the DB has been changed at all
  - Confirm that the integration test PASSes
  - _Requirements: 3.1, 3.2_
  - _Depends: 4.1_
  - _Boundary: Status migration script_

- [ ] 6. Confirming resolution of the CodeQL alert (CWE-916 / #541)
- [ ] 6.1 Re-scan CodeQL after implementation and confirm the alert state
  _Manual/CI: CodeQL runs on GitHub Actions, so it cannot be confirmed in the devcontainer. After pushing the branch, confirm the state of #541 in the CI CodeQL re-scan._
  _Code-level evidence (confirmed in this run): the password **storage** path is scrypt-only (`hash()` in `password-hash.ts` is scrypt, and `setPassword` delegates to `hash()`). SHA-256 remains only in the legacy **verification** path (`SHA256(SEED+plaintext)` inside `verifyLegacy` at `password-hash.ts:273`) and cannot be removed for Req 2.1 backward compatibility. The sha256 at `user/index.js:163` is `generateApiToken` (out of scope). → The CWE-916 storage-path vulnerability is resolved. If the legacy verification line is re-flagged by CodeQL, it needs a dismissal that does not promise a removal date: nothing forces the remaining legacy hashes to disappear, so the verification path can only go once an operator confirms on the admin screen (`password-hash-migration-status`) that no user holds one._
  - Confirm via a CodeQL re-scan whether making the storage path scrypt-based resolves `js/insufficient-password-hash` (alert #541)
  - If the legacy verification path (`SHA256(SEED + plaintext)` inside `verify()`) is re-flagged, apply a **justified dismissal** at that location (e.g. "legacy hash verification only. Not used for new storage. Removable once no user holds a legacy hash")
  - Record in the PR / Issue that the SHA-256 computation cannot be removed for backward compatibility (Req 2.1), and that it has **no scheduled removal date**: a user who never uses their local password keeps their legacy hash indefinitely, so the admin screen (`password-hash-migration-status`) is what tells an operator when the path can finally be deleted
  - Confirm that the alert is resolved on CodeQL (or a justified dismissal is applied)
  - _Requirements: 1.1, 1.3_
  - _Boundary: PasswordHashService_

- [ ] 7. Remove what the no-downgrade decision left without a requirement
- [ ] 7.1 Remove the unreachable category from the shared filters
  - Remove `bothFilter` from `password-hash-format-filters.ts`, together with the part of the module comment that describes it: once the credential lives in one field, no user can hold both formats. Task 0.3 already deleted its other consumers, so 4.1 — which removes the status migration's use of it — is the only thing this waits for
  - Reword the comment in `apps/app/tools/authz-matrix/ws-fixtures.ts` that mentions `passwordHash`
  - Confirm that `git grep -nw bothFilter` finds nothing, and that `pnpm run lint` and the affected tests pass
  - _Requirements: 2.2, 4.1_
  - _Depends: 4.1_
  - _Boundary: User Model, Status migration script_

- [ ] 7.2 Confirm that nothing references the second credential field any more
  - Run `git grep -nw -e passwordHash -e keepLegacyHash -e bothFilter -- apps packages` (a whole-word search, so `passwordHashService` does not match) and confirm it finds nothing
  - Run the type check, lint and the full test suite once on the finished pull request
  - _Requirements: 1.5, 2.2_
  - _Depends: 0.3, 1.2, 1.3, 2.1, 2.2, 2.4, 2.7, 2.8, 3.1, 3.2, 4.1, 5.1, 7.1_
  - _Boundary: User Model, Status migration script_

## v8 (8.0.x line) implementation notes

This spec is implemented on the 8.0.x line (`feat/170496-password-hash-algorithm-v8` → `feat/170496-183017-password-hash-upgrade-v8`). Unlike v7, follow these premises (per `apps/app/.claude/rules/`):

- **Imports have no extension** (do not write `.js`/`.jsx` in relative / `~/` specifiers; `.js` is added only in the build output). The imports in `password-hash.ts` and each modified file follow this convention.
- **The User model is still Mongoose `.js` in v8** (`src/server/models/user/index.js`). Since it has not been migrated to Prisma, edit the Mongoose methods as designed.
- **migrate-mongo (4.1)**: the v8 config is `config/migrate-mongo-config.cjs` (the trigger `pnpm run migrate:migrate-mongo` itself is unchanged). The migration file is `.js` and the co-located integration test is `.integ.ts` (following the existing example `20260721103639-backfill-users-timestamps.integ.ts`). Use a timestamp later than the current latest (`20260721103639`).
- **server-boot-imports**: `PasswordHashService` uses only `node:crypto` (no added cost), so a top-level import is fine. It does not violate the lazy-loading convention for heavyweight SDKs.
- **activity-recording**: this spec only edits conditional expressions within existing routes (login / personal-setting / user-activation), with no route additions or middleware-order changes, so no activity-recording changes are needed.
- The line numbers in the tasks are approximate values (`~`) matched to the v8 actual code. When implementing, grep to confirm the relevant pattern before editing.

## Implementation Notes (implementation log)

- **1.1 (v8)**: `bcryptjs`/`@types/bcryptjs` are absent from the v8 package.json (scrypt is built into `node:crypto`, no new dependency needed). Because `util.promisify(scrypt)` drops the options-bearing overload (TS2554), call `scrypt(pw, salt, keylen, {N,r,p,maxmem}, cb)` via a manual `new Promise` wrapper. Confirmed the type check passes on the v8 tsconfig (`tsgo --noEmit`). Type checking in v8 is `tsgo` (not `tsc`).
- **1.2 (v8)**: (Reopened: `verify()` changes to take one stored value; the rest of this note still applies.) Export a `createPasswordHashServiceForTest(params)` factory (the `ForTest` suffix is load-bearing — it skips the security floor so tests can inject a small N), the env resolver `resolveScryptParamsFromEnv()`, and an env-bound default singleton `passwordHashService` (env names `PASSWORD_SCRYPT_N/R/P`). Defaults N=2^17/r=8/p=1, `maxmem=Math.max(192MB, 128*N*r*2)`. The factory has no floor clamp (allows injecting a small N in tests; ceiling clamp only) / the env path (`resolveScryptParamsFromEnv`) has floor+ceiling clamps + a startup WARNING. `verify()` delegates to verifyScrypt/verifyLegacy and does not throw. To avoid biome's `useAwait` warning, verifyLegacy is a synchronous method. In task 2.2 the User model imports the default singleton `passwordHashService`. **Imports have no extension** (v8 convention).
- **PROCESS (v8)**: Subagents tend to skip the heavy `tsgo --noEmit` (~400s), and **biome/vitest do not detect type errors**, so type errors slipped through commits (tasks 1.2/2.2). Actually occurred: ① pino's `logger.warn` takes **an object as the first argument** (`logger.warn({ error }, 'msg')`. String-first, object-second is TS2769) ② `crowi.env` from `mockDeep<Crowi>()` is a proxy type, so assigning `crowi.env = {…}` is not allowed; set the property as `crowi.env.PASSWORD_SEED = …`. **Run `pnpm exec tsgo --noEmit` once at the completion of each group** (`lint:typecheck` = `tsgo --noEmit`).
- **3.1 (v8)**: Extract the LocalStrategy verify logic into an exported pure function `verifyLocalCredentials(User, username, password, done)` and make `setupLocalStrategy` a thin adapter. `findUserByUsernameOrEmail` (callback) is Promise-wrapped inside passport.ts (the User model's lookup is unchanged). (Reopened: on `needsRehash` it called `setPassword`+`save`; the lazy migration now writes through the User model's conditional `rehashPasswordIfUnchanged`. Record the new shape when the task is redone.) A failure of the migration write is logged only and login continues to succeed. All errors go through try/catch → `done(err)`.
- **2.4 (v8)**: (Reopened: the field-level details recorded here described the two-field implementation; record the single-field ones when the task is redone.) **Because @growi/core consumers import `dist`, `turbo run build --filter @growi/core` is required before the app-level integ tests (2.8/3.2)**. Note: subagent tool executions leak grep/echo permissions into `.claude/settings.json` (outside the boundary) → revert with `git checkout -- .claude/settings.json` before committing.
- **2.2 (v8)**: The User model uses the default singleton via `import { passwordHashService } from '~/server/service/password-hash';` (no extension). `isPasswordValid` passes `crowi.env.PASSWORD_SEED` (= the same accessor as the existing generatePassword) to verify and returns `Promise<VerifyResult>` (not boolean → external callers are awaited in 2.5/3.1). (Reopened: which field `setPassword` writes is redone under the single-field design; record it when the task is redone.) All 5 callers (updatePassword/activateInvitedUser/resetPasswordByRandomString/createUserByEmail/createUserByEmailAndPasswordAndStatus) are awaited. `generatePassword` is kept through 2.3 (findUserByEmailAndPassword is its last caller). This change resolves 2 pre-existing useAwait warnings in updatePassword/activateInvitedUser.
- **1.3 (v8)**: All required matrix cases of 1.3 + the optional extension (weak parameters → needsRehash:true) were covered by `password-hash.spec.ts` (12 cases) for the two-argument `verify()`; the task is reopened to rewrite them for a single stored value. noPassword treats an empty string as absent too, and malformed verifies 3 cases: invalid scrypt envelope / non-hex legacy / corrupt envelope.
- **"Has a password" checks (v8, before the single-field decision)**: `login.js`, `personal-setting/index.js` and `user-activation.ts` were switched from testing `password == null` to `isPasswordSet()`. They stay: with one field the two agree except that `isPasswordSet()` reads `password: ''` as "not set".
