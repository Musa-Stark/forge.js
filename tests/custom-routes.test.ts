import type { Response } from "express";
import { z } from "zod";
import { afterEach, describe, expect, it } from "vitest";
import {
  collection, ErrorCode, fields, ForbiddenError, NotFoundError, RouteContext,
  type Collection, type HandlerFn, type PageMeta, type Route, type Services,
} from "../src/index.js";
import { createTestForge, type TestForge } from "../src/testing/index.js";
import { authForge, makeAdmin, signup } from "./helpers.js";

let t: TestForge;
afterEach(() => t?.close());

/** Answers in the usual envelope, the way a handler of your own should. */
const send = (res: Response, ctx: RouteContext, data: unknown, meta?: PageMeta): void =>
  ctx.services.responses.success(res, { message: "Done.", data, ...(meta ? { meta } : {}) });

const rules = { title: z.string().min(1).max(100), pages: z.number().int().optional() };

/** A `books` collection: the built-in `create` route, plus the routes that a test brings. */
const books = (routes: Route[], extra: Partial<Collection> = {}): Collection =>
  collection({
    type: "crud",
    route: "books",
    model: "Book",
    schema: { title: fields.requiredString, pages: { type: Number }, owner: fields.userRef } as never,
    validations: {
      create: rules,
      note: { note: z.string().min(1).max(20) },
      patch: { status: z.string().default("draft"), title: z.string().optional() },
    },
    routes: [{ method: "post", path: "/", handler: "create", auth: "authenticated", validation: "create" }, ...routes],
    ...extra,
  });

const get = (path: string, handler: HandlerFn, extra: Partial<Route> = {}): Route => ({ method: "get", path, handler, auth: "public", ...extra });

const boot = (...collections: Collection[]) => authForge({}, { collections });

const user = async (email: string) => {
  const client = t.newClient();
  await signup(client, email);
  return client;
};
const idOf = async (email: string) => (await t.data.repository("User").findOne({ email }))!._id;

describe("a function as the handler of a route", () => {
  it("serves the route and gives the function the request, the response and the context", async () => {
    t = await boot(books([get("/hello", (req, res, ctx) => send(res, ctx, { label: ctx.label, model: ctx.modelName, q: req.query.q }))]));
    const res = await t.client.get("/books/hello?q=1");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, message: "Done.", data: { label: "GET /api/v1/books/hello", model: "Book", q: "1" } });
  });

  it("uses the default access level of the collection type when 'auth' is left out", async () => {
    t = await boot(books([{ method: "get", path: "/hello", handler: (_req, res, ctx) => send(res, ctx, "hi") }]));
    expect((await t.client.get("/books/hello")).status).toBe(401);
    const a = await user("a@example.com");
    expect((await a.get("/books/hello")).status).toBe(200);
  });

  it("checks 'auth' and 'roles' before it runs the function", async () => {
    let calls = 0;
    t = await boot(books([get("/desk", (_req, res, ctx) => { calls++; send(res, ctx, "desk"); }, { auth: "authenticated", roles: ["editor"] })]));
    const reader = await user("reader@example.com");
    const editor = await user("editor@example.com");
    await t.data.repository("User").updateById(await idOf("editor@example.com"), { role: "editor" });
    const admin = await makeAdmin(t);

    expect((await t.client.get("/books/desk")).status).toBe(401);
    expect((await reader.get("/books/desk")).status).toBe(403);
    // An administrator is not an editor: roles are matched exactly.
    expect((await admin.get("/books/desk")).status).toBe(403);
    expect((await editor.get("/books/desk")).status).toBe(200);
    expect(calls).toBe(1);
  });

  it("reports the error that the function throws, and the promise that it rejects", async () => {
    t = await boot(books([
      get("/sync", () => { throw new ForbiddenError({ message: "Not for you.", code: ErrorCode.FORBIDDEN }); }),
      get("/async", async () => { throw new NotFoundError({ message: "Gone.", code: ErrorCode.RESOURCE_NOT_FOUND }); }),
      get("/boom", async () => { throw new Error("the database password is hunter2"); }),
    ]));

    const sync = await t.client.get("/books/sync");
    expect(sync.status).toBe(403);
    expect(sync.body).toMatchObject({ success: false, code: "FORBIDDEN", message: "Not for you." });

    const rejected = await t.client.get("/books/async");
    expect(rejected.status).toBe(404);
    expect(rejected.body.code).toBe("RESOURCE_NOT_FOUND");

    const boom = await t.client.get("/books/boom");
    expect(boom.status).toBe(500);
    expect(boom.body.code).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(boom.body)).not.toContain("hunter2");
  });

  it("validates the body with the route's validation when the function calls ctx.parseBody", async () => {
    t = await boot(books([{ method: "post", path: "/note", auth: "public", validation: "note", handler: (req, res, ctx) => send(res, ctx, ctx.parseBody(req.body)) }]));
    const ok = await t.client.post("/books/note", { note: "hi", extra: "dropped" });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toEqual({ note: "hi" });

    const bad = await t.client.post("/books/note", { note: "" });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe("VALIDATION_FAILED");
  });

  it("accepts no body fields at all when the route has no validation", async () => {
    t = await boot(books([{ method: "post", path: "/blank", auth: "public", handler: (req, res, ctx) => send(res, ctx, ctx.parseBody(req.body)) }]));
    expect((await t.client.post("/books/blank", { anything: 1 })).body.data).toEqual({});
  });

  it("keeps only the fields that an update sent (ctx.parseChanges), so a default cannot overwrite a stored value", async () => {
    t = await boot(books([{
      method: "patch", path: "/changes", auth: "public", validation: "patch",
      handler: (req, res, ctx) => send(res, ctx, { parsed: ctx.parseBody(req.body), changes: ctx.parseChanges(req.body) }),
    }]));
    const res = await t.client.patch("/books/changes", { title: "New" });
    expect(res.body.data).toEqual({ parsed: { status: "draft", title: "New" }, changes: { title: "New" } });
  });

  it("checks every item of an array body and names the position of each problem (ctx.parseEach)", async () => {
    t = await boot(books([{ method: "post", path: "/many", auth: "public", validation: "note", handler: (req, res, ctx) => send(res, ctx, ctx.parseEach(req.body)) }]));
    const ok = await t.client.post("/books/many", [{ note: "a" }, { note: "b" }]);
    expect(ok.body.data).toEqual([{ note: "a" }, { note: "b" }]);

    const bad = await t.client.post("/books/many", [{ note: "a" }, { note: "" }, {}]);
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe("VALIDATION_FAILED");
    const text = JSON.stringify(bad.body);
    expect(text).toContain("1.note");
    expect(text).toContain("2.note");
    expect(text).not.toContain("0.note");
  });
});

describe("finding documents (ctx.findDocuments)", () => {
  const shelf = (config: NonNullable<Route["config"]> = {}) =>
    books([
      {
        method: "get", path: "/shelf", auth: "admin-or-owner", config,
        handler: async (req, res, ctx) => {
          const { documents, total, page, meta } = await ctx.findDocuments(req);
          send(res, ctx, { items: await ctx.showDocuments(documents), total, page }, meta);
        },
      },
      {
        method: "get", path: "/shelf/titled/:title", auth: "admin-or-owner",
        handler: async (req, res, ctx) => {
          const { documents, total } = await ctx.findDocuments(req, { filter: { title: String(req.params.title) } });
          send(res, ctx, { titles: documents.map((d) => d.title), total });
        },
      },
      {
        method: "get", path: "/shelf/owned-by/:owner", auth: "admin-or-owner",
        handler: async (req, res, ctx) => {
          const { documents } = await ctx.findDocuments(req, { filter: { owner: String(req.params.owner) } });
          send(res, ctx, documents.map((d) => d.title));
        },
      },
    ]);

  it("lists only the caller's documents on an admin-or-owner route, and every document for an administrator", async () => {
    t = await boot(shelf());
    const a = await user("a@example.com");
    const b = await user("b@example.com");
    for (const title of ["a1", "a2"]) await a.post("/books", { title });
    await b.post("/books", { title: "b1" });

    const mine = await a.get("/books/shelf");
    expect(mine.status).toBe(200);
    expect(mine.body.data.items.map((i: any) => i.title).sort()).toEqual(["a1", "a2"]);
    expect(mine.body.data.total).toBe(2);
    expect(mine.body.meta).toMatchObject({ page: 1, total: 2, pages: 1 });

    const admin = await makeAdmin(t);
    expect((await admin.get("/books/shelf")).body.data.total).toBe(3);
    expect((await t.client.get("/books/shelf")).status).toBe(401);
  });

  it("reads ?page, ?limit and ?sort, and reports the page in meta", async () => {
    t = await boot(shelf());
    const a = await user("a@example.com");
    for (const title of ["b1", "b2", "b3", "b4", "b5"]) await a.post("/books", { title });

    const second = await a.get("/books/shelf?limit=2&page=2&sort=title");
    expect(second.body.data.items.map((i: any) => i.title)).toEqual(["b3", "b4"]);
    expect(second.body.meta).toEqual({ page: 2, limit: 2, total: 5, pages: 3 });
    expect(second.body.data.page).toMatchObject({ page: 2, limit: 2, skip: 2, sort: { title: 1 } });

    const descending = await a.get("/books/shelf?limit=2&sort=-title");
    expect(descending.body.data.items.map((i: any) => i.title)).toEqual(["b5", "b4"]);
  });

  it("answers an empty list with one page", async () => {
    t = await boot(shelf());
    const a = await user("a@example.com");
    const res = await a.get("/books/shelf");
    expect(res.body.data.items).toEqual([]);
    expect(res.body.meta).toMatchObject({ page: 1, total: 0, pages: 1 });
  });

  it("refuses a sort field that is not sortable and a page or limit that is not a number, with 400 INVALID_QUERY", async () => {
    t = await boot(shelf());
    const a = await user("a@example.com");
    for (const query of ["sort=password", "sort=title;drop", "limit=0", "limit=abc", "page=-1"]) {
      const res = await a.get(`/books/shelf?${query}`);
      expect(res.status, query).toBe(400);
      expect(res.body.code, query).toBe("INVALID_QUERY");
    }
  });

  it("narrows the result with a filter, and the access rule still applies", async () => {
    t = await boot(shelf());
    const a = await user("a@example.com");
    const b = await user("b@example.com");
    await a.post("/books", { title: "x" });
    await a.post("/books", { title: "y" });
    await b.post("/books", { title: "x" });

    expect((await a.get("/books/shelf/titled/x")).body.data).toEqual({ titles: ["x"], total: 1 });
    const admin = await makeAdmin(t);
    expect((await admin.get("/books/shelf/titled/x")).body.data).toEqual({ titles: ["x", "x"], total: 2 });
  });

  it("cannot be talked into another user's documents by a filter on the owner", async () => {
    t = await boot(shelf());
    const a = await user("a@example.com");
    const b = await user("b@example.com");
    await a.post("/books", { title: "a1" });
    await b.post("/books", { title: "b1" });

    const res = await a.get(`/books/shelf/owned-by/${await idOf("b@example.com")}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(["a1"]);
  });

  it("applies the populate settings of the route", async () => {
    t = await boot(shelf({ populate: "owner", populateSelect: "name" }));
    const a = await user("a@example.com");
    await a.post("/books", { title: "p" });
    const res = await a.get("/books/shelf");
    expect(res.body.data.items[0].owner).toEqual({ _id: await idOf("a@example.com"), name: "Ada" });
  });
});

describe("loading one document (ctx.loadDocument)", () => {
  const cards = () =>
    books([
      {
        method: "get", path: "/:id/card", auth: "admin-or-owner",
        handler: async (req, res, ctx) => send(res, ctx, await ctx.showDocument(await ctx.loadDocument(req))),
      },
      {
        method: "get", path: "/by/:bookId/title", auth: "admin-or-owner",
        handler: async (req, res, ctx) => send(res, ctx, (await ctx.loadDocument(req, { param: "bookId" })).title),
      },
    ]);

  it("returns the document to its owner and to an administrator", async () => {
    t = await boot(cards());
    const a = await user("a@example.com");
    const id = (await a.post("/books", { title: "mine" })).body.data._id;

    const own = await a.get(`/books/${id}/card`);
    expect(own.status).toBe(200);
    expect(own.body.data).toMatchObject({ _id: id, title: "mine" });
    expect((await (await makeAdmin(t)).get(`/books/${id}/card`)).status).toBe(200);
  });

  it("refuses someone else's document with 403 OWNER_REQUIRED", async () => {
    t = await boot(cards());
    const a = await user("a@example.com");
    const b = await user("b@example.com");
    const id = (await a.post("/books", { title: "private" })).body.data._id;

    const res = await b.get(`/books/${id}/card`);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("OWNER_REQUIRED");
  });

  it("refuses an id that is not an ObjectId with 400 INVALID_OBJECT_ID", async () => {
    t = await boot(cards());
    const a = await user("a@example.com");
    const res = await a.get("/books/not-an-id/card");
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_OBJECT_ID");
  });

  it("answers 404 RESOURCE_NOT_FOUND for a document that does not exist", async () => {
    t = await boot(cards());
    const a = await user("a@example.com");
    const res = await a.get(`/books/${"a".repeat(24)}/card`);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("RESOURCE_NOT_FOUND");
    expect(res.body.message).toBe("Book not found.");
  });

  it("reads the id from another URL parameter when you name it", async () => {
    t = await boot(cards());
    const a = await user("a@example.com");
    const id = (await a.post("/books", { title: "named" })).body.data._id;
    const res = await a.get(`/books/by/${id}/title`);
    expect(res.status).toBe(200);
    expect(res.body.data).toBe("named");
  });
});

describe("showing documents (ctx.showDocument and ctx.showDocuments)", () => {
  const present: HandlerFn = async (req, res, ctx) => send(res, ctx, await ctx.showDocument(await ctx.loadDocument(req)));

  const vault = (): Collection =>
    collection({
      type: "crud", route: "vault", model: "Vault",
      schema: { label: fields.requiredString, memo: { type: String }, secret: fields.encryptedString, pin: { type: String } } as never,
      validations: { create: { label: z.string(), memo: z.string().optional(), secret: z.string(), pin: z.string() } },
      routes: [
        { method: "post", path: "/", handler: "create", auth: "public", validation: "create", encryptedFields: ["secret"], hashedFields: ["pin"] },
        { method: "get", path: "/:id/closed", auth: "public", handler: present },
        { method: "get", path: "/:id/open", auth: "public", decryptedFields: ["secret"], handler: present },
        { method: "get", path: "/:id/trimmed", auth: "public", config: { hiddenFields: ["memo", "_id"] }, handler: present },
        { method: "get", path: "/:id/hidden-and-decrypted", auth: "public", decryptedFields: ["secret"], config: { hiddenFields: ["secret"] }, handler: present },
        {
          method: "get", path: "/", auth: "public", decryptedFields: ["secret"],
          handler: async (req, res, ctx) => send(res, ctx, await ctx.showDocuments((await ctx.findDocuments(req)).documents)),
        },
      ],
    });

  const seed = async () => {
    const created = await t.client.post("/vault", { label: "first", memo: "m", secret: "top secret", pin: "1234" });
    expect(created.status).toBe(201);
    return created.body.data._id as string;
  };

  it("removes the encrypted and the hashed values, as every built-in route does", async () => {
    t = await boot(vault());
    const id = await seed();
    const res = await t.client.get(`/vault/${id}/closed`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ _id: id, label: "first", memo: "m" });
    expect(res.body.data).not.toHaveProperty("secret");
    expect(res.body.data).not.toHaveProperty("pin");
    expect(JSON.stringify(res.body)).not.toContain("argon2");
  });

  it("decrypts the fields that the route lists in decryptedFields", async () => {
    t = await boot(vault());
    const id = await seed();
    const res = await t.client.get(`/vault/${id}/open`);
    expect(res.body.data.secret).toBe("top secret");
    expect(res.body.data).not.toHaveProperty("pin");
  });

  it("removes the fields that the route lists in hiddenFields", async () => {
    t = await boot(vault());
    const id = await seed();
    const res = await t.client.get(`/vault/${id}/trimmed`);
    expect(res.body.data).not.toHaveProperty("memo");
    expect(res.body.data).not.toHaveProperty("_id");
    expect(res.body.data.label).toBe("first");
  });

  it("does not decrypt a field that the same route hides", async () => {
    t = await boot(vault());
    const id = await seed();
    const res = await t.client.get(`/vault/${id}/hidden-and-decrypted`);
    expect(res.body.data).not.toHaveProperty("secret");
    expect(JSON.stringify(res.body)).not.toContain("top secret");
  });

  it("shows a whole list in the same way", async () => {
    t = await boot(vault());
    await seed();
    await t.client.post("/vault", { label: "second", secret: "other secret", pin: "9999" });
    const res = await t.client.get("/vault");
    expect(res.body.data.map((d: any) => d.secret).sort()).toEqual(["other secret", "top secret"]);
    expect(JSON.stringify(res.body)).not.toContain("argon2");
  });
});

describe("other models and the Mongoose model", () => {
  it("finds the repository of any model of the app (ctx.repositoryOf)", async () => {
    t = await boot(books([
      get("/users", async (_req, res, ctx) => send(res, ctx, { users: await ctx.repositoryOf("User").count({}), self: ctx.repository === ctx.repositoryOf("Book") })),
    ]));
    await user("a@example.com");
    await user("b@example.com");
    const res = await t.client.get("/books/users");
    expect(res.body.data).toEqual({ users: 2, self: true });
  });

  it("fails with a configuration error for a model that no collection declares", async () => {
    t = await boot(books([get("/ghost", (_req, res, ctx) => send(res, ctx, ctx.repositoryOf("Ghost")))]));
    const res = await t.client.get("/books/ghost");
    expect(res.status).toBe(500);
    expect(res.body.code).toBe("CONFIGURATION_ERROR");
  });

  it("has no Mongoose model when the app does not run on MongoDB (ctx.Model)", async () => {
    t = await boot(books([get("/model", (_req, res, ctx) => send(res, ctx, { hasModel: ctx.Model !== undefined }))]));
    expect((await t.client.get("/books/model")).body.data).toEqual({ hasModel: false });
  });

  const stubContext = (services: unknown, repository?: never) =>
    new RouteContext(
      services as Services,
      { type: "crud", route: "books", model: "Book", routes: [] },
      { method: "get", path: "/", handler: "readAll" },
      undefined,
      repository,
    );

  it("hands out the model of the data source under the name of the collection's model", () => {
    const asked: string[] = [];
    const ctx = stubContext({ data: { nativeModel: (name: string) => (asked.push(name), { native: name }) } });
    expect(ctx.Model).toEqual({ native: "Book" });
    expect(asked).toEqual(["Book"]);
  });

  it("explains that a collection needs a model and a schema before it can read documents (ctx.requireRepository)", () => {
    const ctx = stubContext({ data: {} });
    expect(() => ctx.requireRepository()).toThrow(/The 'books' collection needs a 'model' and a 'schema'\./);
  });
});

describe("cookies of your own (ctx.cookies)", () => {
  const shop = () =>
    books([
      {
        method: "post", path: "/theme", auth: "public",
        handler: (req, res, ctx) => { ctx.cookies.set(res, "theme", String(req.query.value), { maxAge: "7d" }); send(res, ctx, "set"); },
      },
      { method: "get", path: "/theme", auth: "public", handler: (req, res, ctx) => send(res, ctx, { theme: ctx.cookies.get(req, "theme") ?? null }) },
      { method: "delete", path: "/theme", auth: "public", handler: (_req, res, ctx) => { ctx.cookies.clear(res, "theme"); send(res, ctx, "cleared"); } },
      { method: "post", path: "/steal", auth: "public", handler: (_req, res, ctx) => { ctx.cookies.set(res, "refreshToken", "x"); send(res, ctx, "no"); } },
      { method: "delete", path: "/steal", auth: "public", handler: (_req, res, ctx) => { ctx.cookies.clear(res, "accessToken"); send(res, ctx, "no"); } },
    ]);

  it("sets a cookie with the attributes of the session cookies, and reads it back on the next request", async () => {
    t = await boot(shop());
    const set = await t.client.post("/books/theme?value=dark");
    expect(set.status).toBe(200);
    const [line] = set.headers.getSetCookie();
    expect(line).toMatch(/^theme=dark;/);
    expect(line).toMatch(/Max-Age=604800/);
    expect(line).toMatch(/Path=\/;/);
    expect(line).toMatch(/HttpOnly/);
    expect(line).toMatch(/SameSite=Lax/);
    expect(line).not.toMatch(/Domain=/);

    expect((await t.client.get("/books/theme")).body.data).toEqual({ theme: "dark" });
    expect((await t.newClient().get("/books/theme")).body.data).toEqual({ theme: null });
  });

  it("encodes the value, so any text arrives as it was sent", async () => {
    t = await boot(shop());
    const value = "a; b=c, d é";
    const set = await t.client.post(`/books/theme?value=${encodeURIComponent(value)}`);
    expect(set.headers.getSetCookie()[0]).toMatch(/^theme=a%3B%20b%3Dc%2C%20d%20%C3%A9;/);
    expect((await t.client.get("/books/theme")).body.data.theme).toBe(value);
  });

  it("clears the cookie", async () => {
    t = await boot(shop());
    await t.client.post("/books/theme?value=dark");
    expect(t.client.cookies).toHaveProperty("theme", "dark");
    await t.client.delete("/books/theme");
    expect(t.client.cookies).not.toHaveProperty("theme");
    expect((await t.client.get("/books/theme")).body.data).toEqual({ theme: null });
  });

  it("uses the cookie domain of the configuration", async () => {
    t = await authForge({ cookie: { domain: ".example.com" } }, { collections: [shop()] });
    const set = await t.client.post("/books/theme?value=dark");
    expect(set.headers.getSetCookie()[0]).toMatch(/Domain=\.example\.com;/);
  });

  it("refuses to set or clear a session cookie", async () => {
    t = await boot(shop());
    const set = await t.client.post("/books/steal");
    expect(set.status).toBe(500);
    expect(set.body.code).toBe("CONFIGURATION_ERROR");
    expect(set.headers.getSetCookie()).toEqual([]);

    const cleared = await t.client.delete("/books/steal");
    expect(cleared.status).toBe(500);
    expect(cleared.headers.getSetCookie()).toEqual([]);
  });
});

describe("settings that a function of your own would ignore", () => {
  const startError = async (routes: Route[]) => {
    try {
      t = await authForge({}, {
        collections: [books(routes)],
        cloudinaryAPIKey: "k", cloudinaryAPISecret: "s", cloudinaryCloudName: "c",
      });
    } catch (error) {
      return error as Error & { code?: string; details?: { problems?: string[] } };
    }
    throw new Error("expected startup to fail");
  };
  const own = (extra: Partial<Route>): Route => ({ method: "get", path: "/x", auth: "public", handler: () => undefined, ...extra });

  it.each([
    ["files", { files: [{ paramField: "a", schemaField: "title" }] }, /'files' cannot be used when 'handler' is your own function: the upload is read by the built-in create, update, addFile and updateFile handlers only\./],
    ["actions", { actions: { before: [{ customAction: () => undefined }] } }, /'actions' cannot be used when 'handler' is your own function: actions run around the built-in handlers only\. Call your code from the handler instead\./],
    ["encryptedFields", { encryptedFields: ["title"] }, /'encryptedFields' cannot be used when 'handler' is your own function:.*ctx\.services\.transformer\.encrypt/],
    ["hashedFields", { hashedFields: ["title"] }, /'hashedFields' cannot be used when 'handler' is your own function:.*ctx\.services\.transformer\.hash/],
  ] as Array<[string, Partial<Route>, RegExp]>)("refuses '%s' at start-up and names the route", async (_name, extra, message) => {
    const error = await startError([own(extra)]);
    expect(error.code).toBe("CONFIGURATION_ERROR");
    expect(error.message).toMatch(/GET \/books\/x: /);
    expect(error.message).toMatch(message);
  });

  it("reports every setting that would be ignored, all at once", async () => {
    const error = await startError([
      own({
        files: [{ paramField: "a", schemaField: "title" }],
        actions: { after: [{ customAction: () => undefined }] },
        encryptedFields: ["title"],
        hashedFields: ["title"],
      }),
    ]);
    expect(error.details?.problems).toHaveLength(4);
  });

  it("still accepts the same settings on a built-in handler", async () => {
    t = await boot(books([{ method: "post", path: "/many", handler: "create", auth: "authenticated", validation: "create", hashedFields: ["title"], actions: { after: [{ customAction: () => undefined }] } }]));
    expect(t.forge.collections.find((c) => c.route === "books")?.routes).toHaveLength(2);
  });

  it("names a function of your own among the ways to serve a route that has an unknown handler", async () => {
    const error = await startError([{ method: "get", path: "/x", auth: "public", handler: "nope" as never }]);
    expect(error.message).toMatch(/handler 'nope' is not available for collections of type 'crud'\..*or a function of your own\./);
  });
});

describe("a function in an auth collection", () => {
  it("uses the strict limiter of the sign-in routes, because it may be a way to guess a secret", async () => {
    t = await createTestForge({
      authMaxReqLimit: 2,
      collections: [
        collection({
          type: "auth", route: "people", model: "Person",
          schema: { email: fields.email, password: fields.password } as never,
          routes: [
            { method: "get", path: "/ping", auth: "public", handler: (_req, res, ctx) => send(res, ctx, "pong") },
            { method: "post", path: "/signout", handler: "logout" },
          ],
        }),
      ],
    });
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) statuses.push((await t.client.get("/people/ping")).status);
    expect(statuses).toEqual([200, 200, 429]);
  });
});
