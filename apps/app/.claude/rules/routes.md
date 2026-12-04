# Routes

Authentication, authorization, and handler conventions for Express routes in `apps/app`.
(For what a route module may execute at the top level, see `esm-authoring.md`.)

## Reuse the standard middleware chain

A new router authenticates and authorizes through the standard `apps/app` chain, in this
order. This includes a self-contained feature such as `features/growi-vault`.

```
accessTokenParser(...),
loginRequiredFactory(crowi, isGuestAllowed[, fallback]),
excludeReadOnlyUser,     // write routes
...validators,
apiV3FormValidator,
handler,
```

Do not re-implement the decision inside the feature. `aclService.isGuestAllowedToRead()`,
which `loginRequiredFactory` consults, is the single source for whether a guest may read.

Why: an authorization check written separately does not follow when the main app's rules
change (guest mode, `wikiMode`, a future ACL). The vault's `/vault.git` route once
decided on its own and let anonymous clones through under the default
`security:restrictGuestMode='Deny'`.

For where `addActivity` goes in this chain, see `activity-recording.md`.

## When the transport differs

A route whose client cannot use the standard credentials or responses (a git client
sends HTTP Basic and cannot follow a redirect to `/login`) keeps the difference in two
places and leaves the decision to the standard middleware:

1. a thin credential adapter in front of the chain (for example HTTP Basic → access
   token), and
2. the `fallback` argument of `loginRequiredFactory`, for how to reject (for example a
   401 challenge instead of the redirect).

`features/growi-vault/server/routes/vault-gateway.ts` is the reference.

A deliberate departure from the chain (no `certifyOrigin` / CSRF check, no
`excludeReadOnlyUser`, ...) is written down as a design decision, in the spec and at the
router, as that file does. Do not leave it as an implicit difference.

## `loginRequired` is the guest-allowed one

Route files conventionally define both of these, and the names read the wrong way round:

```typescript
const loginRequired = loginRequiredFactory(crowi, true);   // guests allowed when the ACL permits
const loginRequiredStrictly = loginRequiredFactory(crowi); // login required
```

## An async handler must respond on every path

Express 4 does not catch a rejected promise from an async handler. A throw outside the
handler's own `try` / `catch` sends no response at all, and the client waits until it
times out, even when the database write has already succeeded. Wrap the whole body and
answer in the `catch` (`res.apiv3Err(...)` for apiv3).

## In review

Ask whether the route's authorization reads the same single source as the main app.
