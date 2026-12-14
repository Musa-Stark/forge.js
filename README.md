# StarkForge

**Describe your data and who may use it. StarkForge builds the REST API.**

`@starklabs/forge` is a TypeScript backend framework on top of Express 5, MongoDB and Zod. You write one object for each resource, and it gives you the routes, validation, sign-in, permissions, uploads, email and consistent errors, with safe defaults.

## Install

```bash
npm install @starklabs/forge zod
```

You need:

- Node.js 20 or newer.
- A MongoDB server. In development, StarkForge looks for one at `mongodb://127.0.0.1:27017` unless you set `mongoDBURI`.
- An ES module project. The package is published as ES modules only, so use `import` and not `require`.

The package includes its own TypeScript types.

## Quick Start

Run TypeScript files with `tsx` in a project whose `package.json` has `"type": "module"`:

```bash
npm pkg set type=module
npm install --save-dev tsx typescript @types/node
```

Describe a collection. Anyone can read products, a signed-in user can add them and only an administrator can delete them:

```ts
// src/collections/products.ts
import { collection, defineRoutes, fields } from "@starklabs/forge";
import { z } from "zod";

export const products = collection({
  type: "crud",
  route: "products",
  model: "Product",
  schema: {
    name: fields.requiredString,
    price: fields.requiredNumber,
  },
  validations: {
    create: { name: z.string().min(1).max(120), price: z.number().min(0) },
  },
  routes: defineRoutes([
    { method: "get", path: "/", handler: "readAll", auth: "public" },
    { method: "get", path: "/:id", handler: "read", auth: "public" },
    { method: "post", path: "/", handler: "create", auth: "authenticated", validation: "create" },
    { method: "delete", path: "/delete/:id", handler: "remove", auth: "admin" },
  ]),
});
```

Start the server with the built-in sign-in routes:

```ts
// src/server.ts
import { Forge, fields } from "@starklabs/forge";
import { products } from "./collections/products.js";

const forge = new Forge({
  jwtSecret: process.env.JWT_SECRET,
  builtinConfig: {
    auth: {
      mode: "builtin",
      signupMode: "credentials",
      loginMode: "credentials",
      mongooseConfig: {
        model: "User",
        schema: {
          name: fields.requiredString,
          email: fields.email,
          password: fields.password,
          role: fields.role,
        },
      },
    },
  },
  collections: [products],
});

await forge.start();
```

`JWT_SECRET` signs the sessions and needs at least 32 characters. Generate one:

```bash
node --input-type=module -e "import { generateJWTSecret } from '@starklabs/forge'; console.log(await generateJWTSecret());"
```

Save the printed value in a file named `.env` as `JWT_SECRET=` followed by the value, then run the server:

```bash
npx tsx --env-file=.env src/server.ts
```

The API now answers at `http://localhost:5000/api/v1`:

```bash
curl http://localhost:5000/api/v1/products
```

```json
{ "success": true, "message": "Product list fetched successfully.", "data": [], "meta": { "page": 1, "limit": 50, "total": 0, "pages": 1 } }
```

Sign up at `POST /api/v1/auth/signup` to get a session, then add products. A new account has the role `user`, so the [Quickstart](DOCS_URL/docs/get-started/quickstart) also shows how to make the first administrator.

## What Is Included

- **Routes from config.** Create, read, list, update, delete and bulk routes from one collection object, with pagination, sorting and ownership.
- **Validation and errors.** Zod rules for every request body, and one JSON error shape with a code for every failure.
- **Sign-in.** Passwords, emailed codes, magic links, Google, GitHub and authenticator-app two-factor, with rotating refresh tokens.
- **Authorization.** Access levels, roles and per-user ownership on every route.
- **Secure by default.** Argon2id password hashing, input sanitizing, rate limits, secure headers, CORS with origin checks and field encryption.
- **Uploads and email.** Cloudinary or your own storage, and built-in email templates sent through Resend or your own provider.
- **Testable and extensible.** An in-memory test setup with fakes for email, storage and social sign-in, and replaceable database, email and storage layers, sign-in providers and collection types.

## Entry Points

| Import | What it gives you |
| --- | --- |
| `@starklabs/forge` | `Forge`, `collection`, `defineRoutes`, `fields`, `generateJWTSecret`, `generateMasterKey`, the error classes, `OAuthProvider`, `FeatureModule` and the types |
| `@starklabs/forge/testing` | `createTestForge`, `testAuthConfig`, `TestClient`, `InMemoryDataSource` and fakes for email, storage and social sign-in |

## Links

- [Documentation](DOCS_URL/docs/get-started/introduction)
- [Changelog](DOCS_URL/docs/upgrading/changelog)
- [Migrating From 1.x](DOCS_URL/docs/upgrading/migrating-from-1x)
- [Security Policy](DOCS_URL/docs/project/security-policy)
- [Source Code](https://github.com/Musa-Stark/forge.js)
- [Issues](https://github.com/Musa-Stark/forge.js/issues)

## License

MIT, Copyright (c) 2026 Musa Stark.
