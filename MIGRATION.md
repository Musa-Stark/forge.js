# Migrating from Forge 1.x to 2.0

Most apps need three changes: the entry point, a few options, and any code that relies on the behaviours below. The documentation has a step-by-step version of this guide ("Migrating From 1.x") and a full "Changelog".

**Back up the database before the first start of 2.0.** A user who signs in on 2.0 gets a new password hash that 1.x cannot read, so going back to 1.x means a password reset for every user who signed in since the upgrade.

## 1. Entry point

```diff
- import StarkForge, { startServer } from "@starklabs/forge";
- new StarkForge({ ...options });
- startServer();
+ import { Forge } from "@starklabs/forge";
+ const forge = new Forge({ ...options });
+ await forge.start();
```

`StarkForge` and `startServer()` still work in every 2.x release (deprecated). The old module-level `app` export is gone: use `forge.app` (an Express instance) before calling `start()`, or `forge.build()` for tests. A route that you add to `forge.app` after `start()` is never reached.

The framework no longer calls `process.exit()`. Bad configuration throws a `ConfigurationError` (code `CONFIGURATION_ERROR`) listing **all** problems, one per line.

The package no longer depends on `dotenv`, `mongodb` or `streamifier`. If your code imports `dotenv`, install it yourself, or start Node with `--env-file=.env`. The MongoDB driver comes with Mongoose.

**New start-up checks.** A 1.x app that ignored one of these now stops with a clear message:

- `jwtSecret` is at least 32 characters, and `masterKey` is a base64 key of 32 bytes.
- `systemEmailSender` looks like `Acme <no-reply@acme.example>`. 1.x accepted a bare address and failed when the first email was sent.
- Every action is `{ customAction }` or `{ emailAction }`. 1.x skipped the form `{ type: "custom", handler }` without a word, so it never ran.
- A route that checks roles does not run with `auth.verifyAccessUser: false`. 1.x then refused every caller, administrators included.
- A `removeAll` route uses `admin` or `admin-or-owner`.
- `frontendURL` and `frontendURLs` hold http(s) addresses.

**Removed**

| 1.x | 2.0 |
| --- | --- |
| `app` | `forge.app` (the Express app of your `Forge` instance) |
| `getModel({ model, ... })` | Inside an action, `ctx.repositoryOf("Product")` (a repository with `findById`, `find`, `create` and more) or `ctx.Model` for the model of the route itself. Inside a handler function, `ctx.repositoryOf` too. Outside a request, `forge.services.data.repository("Product")` after `forge.build()` (or `await forge.start()`), or `forge.services.data.nativeModel?.("Product")` for the Mongoose model (it returns `unknown`, so cast it). |
| `getItem({ model, _id, ... })` | In a handler function, `ctx.loadDocument(req)` for one document and `ctx.findDocuments(req)` for a page of documents. Elsewhere, `await forge.services.data.repository("Product").findById(id)`. |
| `fields.recruitmentStatus` | A field that you write yourself with `type`, `enum` and `default` |
| the `internalRoles` option | Nothing: 1.x declared it, but no code ever read it |

## 2. Options

| 1.x | 2.0 |
| --- | --- |
| `maxReqLimit: 999999…` | default `100` per window; add `authMaxReqLimit` (default 20) for credential endpoints |
| `"0s"` duration meant 1 second | means 0 |
| `jwtSecret` any length | at least 32 characters (`generateJWTSecret()`) |
| `masterKey` any string | base64 32-byte key (`generateMasterKey()`). Keep the key that encrypted your data: a new key cannot read old values. |
| `generateJWTSecret()` and `generateMasterKey()` printed the value after one second and returned nothing | both **return** the value and print nothing; a script that relied on the printed line needs a `console.log` |
| `frontendURL(s)` accepted but **unused** | now configure CORS (with credentials) and the CSRF origin check; `corsConfig` still overrides. Only the origin is kept: a path, a trailing slash or a default port is dropped. The strings in `corsConfig.origin` count as origins for the check; an origin that `corsConfig` allows by pattern or function is refused with `403 CSRF_ORIGIN_REJECTED` for requests that change data until you add it to `frontendURLs`. |
| password ≥ 6 | password 8–128 (existing users with shorter passwords can still log in) |
| `domain` (cookie domain, required and applied only in production) | `builtinConfig.auth.cookie.domain`. The old `domain` option still works in production and logs a deprecation warning; outside production it is ignored, as before. Host-only cookies (no `domain`) are now the default and the safest choice. |
| `mongoDBURI` is a server address, and `databaseName` is appended | the same: keep the database name out of the URI. `databaseName` (default `starkForge`) always wins over a name written in the URI. `mongoDBURI` is not required when you pass your own `dataSource`. |

New: `adminRoles`, `protectedFields`, `authMaxReqLimit`, `rateLimitStore`, `rateLimitPassOnStoreError`, `trustProxy`, `logRequests`, `exposeErrorDetails`, `bodyLimit`, `defaultPageSize`/`maxPageSize`, `uploadMaxFileSize`/`uploadMaxFiles`, `logoUrl`, `auth.otp.*`, `auth.refreshReuseGracePeriod`, `auth.cookie.*`.

## 3. Behaviour changes

**API surface**
- `POST /auth/verify-otp`, `resend-otp`, `forgot-password` and `reset-password` are public. The 1.x built-in routes declared them `authenticated`, although the caller has no session yet at that point.
- The `GET` variants of `/auth/logout` and `/auth/refresh-token` are removed (the `POST` ones stay). State-changing GETs are CSRF-able. Logout no longer needs a valid access token.
- The refresh token cookie is sent only to `/api/v1/auth/refresh-token` and `/api/v1/auth/logout` (1.x sent it to every route). A replaced refresh token that comes back within `refreshReuseGracePeriod` (10 seconds) is answered with `REFRESH_TOKEN_ROTATED` and the session stays open; later reuse closes the whole session.
- `POST /auth/reset-password` takes `{ email, resetToken, password }`. `resetToken` is returned by `verify-otp` for `purpose: "password_reset"`.
- `POST /auth/forgot-password` always answers 200: for an unknown address (1.x answered `404 User not found.`) and when the mail provider fails (the failure is logged).
- `GET` list routes return `{ data, meta }` and **paginate** (`page`, `limit`, `sort`). An empty collection is `200 []`, not 404. 1.x returned every document.
- Validation failures are **422** (1.x used 409); malformed ids and JSON are 400; duplicate keys are 409; server misconfiguration is 500 (1.x used 404/409).
- Every error carries a `code` and a `requestId`; see the README table.
- **Success answers changed.** `create` and `createBulk` answer **201** (1.x: 200). `remove`, `removeMultiple`, `removeAll` and `DELETE /account/me` answer **200** (1.x: 202). A delete that finds nothing answers 200 with `deleted: 0` (1.x: 404), and the count is called `deleted` (1.x: `deletedCount`).
- Updating a profile password requires `currentPassword`, and closes all sessions.
- `PATCH /account/me` no longer changes the email address: a different address answers 422 (`email: The email address cannot be changed here`). The address identifies the account for emailed codes, magic links and account linking, so a new one has to be proven first, and this route cannot do that. Sending back the current address is accepted. Offer an email change through a route of your own that verifies the new address.
- The health route checks the database and answers 503 while it is down (1.x answered a fixed message, and had no `PUT`).
- Sign-up, login, code and reset routes share a stricter per-IP limit, `authMaxReqLimit` (20 per window by default), on top of the global one.

**Data**
- `populate` returns only `_id` by default. 1.x returned `_id` and `email`, so a route that reads `owner.email` needs `config.populateSelect: "_id email"`.
- Password fields use `select: false`; query them explicitly with `{ withSecrets: ["password"] }`.
- OTP codes and pending sign-ups live in a `ForgeOtpRequest` collection (TTL-indexed), and refresh tokens in `ForgeRefreshToken` (SHA-256 hashed). The 1.x collections are not read and not deleted; users must sign in again once.
- Stored password hashes keep working and are upgraded on next login. Encrypted fields keep the same stored format, so use the same `masterKey`.
- `fields.objectArray` replaced every item with an empty object and defaulted to a list holding one empty object. It now keeps every key and defaults to `[]`. Documents that 1.x saved cannot be repaired, because the keys were never stored.

**Actions**
- Hooks are `{ customAction }` / `{ emailAction }`. The context gained `repository` and `repositoryOf(name)`; `operation`, `item` and `result` were there in 1.x.
- **Actions are awaited, in order.** 1.x started them and moved on: an error that an action threw escaped as an unhandled rejection (which ends a Node.js process), a returned value was lost, and an action could not stop a request. Now a `before` action that throws stops the request, and a failure in an `after` action is logged while the answer stays as it was.
- **A returned value counts.** A `before` action that returns a plain object replaces `req.body` (validation then checks the new body), and an `after` action that returns a value replaces `data` in the answer. An arrow function that returns a created document by accident now changes the request or the answer: give it a block body.
- `removeMultiple` and `removeAll` ran the `before` list a second time after the delete and never ran the `after` list. Each list now runs once, in its place.
- E-mail template values are HTML-escaped. If you relied on passing HTML in a template field, use `type: "raw"` with `rawBody`. Built-in emails show emoji icons instead of inline SVG, which many mail clients do not display; set `logoUrl` to show your own logo.

**Access control**
- `admin-or-owner` list routes return only the caller's documents (1.x returned everything when the first item matched).
- `role` (and any `protectedFields`) can only be set by administrators, including at signup.
- `removeAll` is rejected at startup unless the route is `admin`/`admin-or-owner` (1.x allowed only `admin` and answered every request to another route with 409). On `admin-or-owner` it deletes only the caller's documents.
- Admin checks use `adminRoles` instead of the literal `"admin"`.

**The role check (`checkAdmin`) is renamed and fixed**
- 1.x: `checkAdmin` at `GET /admin/check`, admins only, returned `{ role }`. The name was wrong (it reported *any* role) and the admin-only route meant non-admins could never ask for theirs.
- 2.0: `checkRole` at `GET /account/role`, **any signed-in user, any role**, returns `{ role, isAdmin }`; `404 ROLE_NOT_FOUND` if the account has no role.
- Still working, but deprecated (a warning is logged at startup): `builtinConfig.admin` (`GET /admin/check`, now also returns `{ role, isAdmin }`), `type: "admin"` collections, and the handler name `checkAdmin`. Rename `checkAdmin` to `checkRole`, and move it to a `type: "account"` collection.
- The `AuthRole` type is now `AccessLevel`; `AuthRole` remains as a deprecated alias.
- New: `roles: [...]` on any route restricts it to specific roles (see the README).
- New startup check: routes that need a role (`roles`, `auth: "admin"`, `"admin-or-owner"`) are refused when `auth.verifyAccessUser` is `false`, which in 1.x silently locked every admin out.

## 4. New: social sign-in

Optional and additive: add `auth.oauth` (see the README) to enable "Sign in with Google / GitHub" and your own providers. It adds three `GET` routes and a `ForgeOAuthIdentity` collection; nothing changes for apps that do not configure it.

## 5. New: magic link and two-factor

Also optional and additive (`auth.magicLink`, `auth.mfa`; see the README). Enabling `mfa` requires a `masterKey`. Existing sign-in flows behave exactly as before for users who have not turned two-factor on. `GET /auth/methods` tells a front end which sign-in methods are switched on.

## 6. New: routes and extensions of your own

- **Helpers for a `handler` that is a function:** `ctx.findDocuments`, `ctx.loadDocument`, `ctx.showDocument` (hides private fields) and `ctx.cookies`, next to `ctx.repository` and `ctx.repositoryOf`.
- **Show a hidden field:** a name that starts with `!` in a route's `config.hiddenFields` shows a field that responses hide on their own (the `__v` key, a `select: false` field or a hash). In 1.x it worked only for `password`.
- **Email:** pass your own `emailProvider` as the second argument of `new Forge`. Without a Resend key, a custom provider still sends sign-in codes.
- **Uploads:** `required: true` on an upload entry of a `create` route answers `400 UPLOAD_REQUIRED` when the file is missing. A second file in a field that is not `multiple` answers `400 UPLOAD_TOO_MANY_FILES`. The limit options are validated at startup. Cloudinary joins the `storageProviders` that you pass whenever its three options are set, unless one of yours is named `cloudinary`.
- **Your own modules:** `Collection.type` and `Route.handler` accept the names that your modules use, so built-in handler names are checked at startup instead of by the compiler. The types that a data source needs (`FindOptions`, `PopulateOption`, `IndexDefinition`, `MongooseDataSourceOptions`) are exported.

## 7. Testing

`@starklabs/forge/testing` replaces the need for a database in tests: `createTestForge(options, deps, setup)` starts the whole app on a random port with an in-memory database and fake email, storage and social sign-in. The optional third argument runs after the `Forge` is created and before it starts, for `forge.use(...)` or for registering a provider. See the README.
