import { z } from "zod";
import { afterEach, describe, expect, it } from "vitest";
import { collection, fields, Logger, type Collection, type LogSink, type Route } from "../src/index.js";
import type { TestForge } from "../src/testing/index.js";
import { authForge } from "./helpers.js";

let t: TestForge;
afterEach(() => t?.close());

const capture = () => {
  const lines: Array<{ level: string; message: string }> = [];
  const sink: LogSink = { write: (level, message) => void lines.push({ level, message }) };
  return { lines, logger: new Logger("debug", sink) };
};

const shows = (...hiddenFields: string[]): Pick<Route, "config"> => ({ config: { hiddenFields } });

const schema = {
  title: fields.requiredString,
  internal: { type: String, select: false },
  note: { type: String },
  pin: { type: String },
  secret: fields.encryptedString,
} as never;

const validations = {
  create: { title: z.string(), internal: z.string().optional(), note: z.string().optional(), pin: z.string().optional(), secret: z.string().optional() },
  patch: { title: z.string().optional(), internal: z.string().optional(), note: z.string().optional() },
};

/**
 * One collection, two sets of routes. The routes under `/open` list `!internal`; the others list nothing, so they show what a route
 * shows by default. The `/open` routes come first because `/:id` would otherwise take `open` for an id.
 */
const notes = (): Collection =>
  collection({
    type: "crud", route: "notes", model: "Note", schema, validations,
    routes: [
      { method: "post", path: "/open/bulk", handler: "createBulk", auth: "public", validation: "create", ...shows("!internal") },
      { method: "post", path: "/open", handler: "create", auth: "public", validation: "create", ...shows("!internal") },
      { method: "get", path: "/open", handler: "readAll", auth: "public", ...shows("!internal") },
      { method: "get", path: "/open/:id", handler: "read", auth: "public", ...shows("!internal") },
      { method: "patch", path: "/open/:id", handler: "update", auth: "public", validation: "patch", ...shows("!internal") },
      { method: "delete", path: "/open/:id", handler: "remove", auth: "public", ...shows("!internal") },
      { method: "post", path: "/", handler: "create", auth: "public", validation: "create", hashedFields: ["pin?"], encryptedFields: ["secret?"] },
      { method: "get", path: "/", handler: "readAll", auth: "public" },
      { method: "get", path: "/:id", handler: "read", auth: "public" },
      { method: "patch", path: "/:id", handler: "update", auth: "public", validation: "patch" },
      { method: "delete", path: "/:id", handler: "remove", auth: "public" },
    ],
  });

const boot = (...collections: Collection[]) => authForge({}, { collections });

const seed = async (path = "/notes/open", extra: Record<string, unknown> = {}) => {
  const res = await t.client.post(path, { title: "first", internal: "for staff", note: "n", ...extra });
  expect(res.status).toBe(201);
  return res.body.data._id as string;
};

describe("a field that the schema keeps out of queries (select: false)", () => {
  it("is hidden on every route that does not list it with '!'", async () => {
    t = await boot(notes());
    const id = await seed("/notes");
    expect(t.data.repository("Note").dump()[0]).toMatchObject({ internal: "for staff" });

    const responses = [
      await t.client.get("/notes"),
      await t.client.get(`/notes/${id}`),
      await t.client.patch(`/notes/${id}`, { note: "changed" }),
      await t.client.delete(`/notes/${id}`),
    ];
    for (const res of responses) {
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain("for staff");
    }
  });

  it("is shown when creating, with '!internal'", async () => {
    t = await boot(notes());
    const res = await t.client.post("/notes/open", { title: "t", internal: "for staff" });
    expect(res.body.data.internal).toBe("for staff");
  });

  it("is shown when creating several documents at once", async () => {
    t = await boot(notes());
    const res = await t.client.post("/notes/open/bulk", [{ title: "a", internal: "one" }, { title: "b", internal: "two" }]);
    expect(res.status).toBe(201);
    expect(res.body.data.map((d: any) => d.internal)).toEqual(["one", "two"]);
  });

  it("is read from the database and shown when listing and reading", async () => {
    t = await boot(notes());
    const id = await seed();
    await seed("/notes/open", { title: "second", internal: "also for staff" });

    const list = await t.client.get("/notes/open?sort=title");
    expect(list.body.data.map((d: any) => d.internal)).toEqual(["for staff", "also for staff"]);
    const one = await t.client.get(`/notes/open/${id}`);
    expect(one.body.data.internal).toBe("for staff");
  });

  it("is still shown after an update that did not send it", async () => {
    t = await boot(notes());
    const id = await seed();
    const res = await t.client.patch(`/notes/open/${id}`, { title: "renamed" });
    expect(res.body.data).toMatchObject({ title: "renamed", internal: "for staff" });
  });

  it("shows the new value after an update that changed it", async () => {
    t = await boot(notes());
    const id = await seed();
    const res = await t.client.patch(`/notes/open/${id}`, { internal: "changed" });
    expect(res.body.data.internal).toBe("changed");
    expect(t.data.repository("Note").dump()[0]!.internal).toBe("changed");
  });

  it("is shown in the response of a delete", async () => {
    t = await boot(notes());
    const id = await seed();
    const res = await t.client.delete(`/notes/open/${id}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ _id: id, title: "first", internal: "for staff" });
    expect(t.data.repository("Note").dump()).toHaveLength(0);
  });

  it("stays hidden on the sibling routes of the same collection", async () => {
    t = await boot(notes());
    const id = await seed();
    expect(JSON.stringify((await t.client.get("/notes")).body)).not.toContain("for staff");
    expect(JSON.stringify((await t.client.get(`/notes/${id}`)).body)).not.toContain("for staff");
  });

  it("can be sorted on a route that shows it, and cannot on a route that hides it", async () => {
    t = await boot(notes());
    await seed("/notes/open", { title: "a", internal: "b-value" });
    await seed("/notes/open", { title: "b", internal: "a-value" });

    const shown = await t.client.get("/notes/open?sort=internal");
    expect(shown.status).toBe(200);
    expect(shown.body.data.map((d: any) => d.internal)).toEqual(["a-value", "b-value"]);

    const hidden = await t.client.get("/notes/?sort=internal");
    expect(hidden.status).toBe(400);
    expect(hidden.body.code).toBe("INVALID_QUERY");
  });
});

describe("a hashed field", () => {
  const withPin = (...hiddenFields: string[]): Collection =>
    collection({
      type: "crud", route: "pins", model: "Pin",
      schema: { label: fields.requiredString, pin: { type: String } } as never,
      validations: { create: { label: z.string(), pin: z.string() } },
      routes: [
        { method: "post", path: "/", handler: "create", auth: "public", validation: "create", hashedFields: ["pin"] },
        { method: "get", path: "/:id", handler: "read", auth: "public" },
        { method: "get", path: "/raw/:id", handler: "read", auth: "public", ...shows(...hiddenFields) },
      ],
    });

  it("is write-only on every route, and '!pin' shows the stored hash on the route that lists it", async () => {
    const { lines, logger } = capture();
    t = await authForge({}, { collections: [withPin("!pin")] }, { logger });
    const created = await t.client.post("/pins", { label: "l", pin: "1234" });
    expect(created.status).toBe(201);
    expect(created.body.data).not.toHaveProperty("pin");
    const id = created.body.data._id;

    expect((await t.client.get(`/pins/${id}`)).body.data).not.toHaveProperty("pin");
    const raw = await t.client.get(`/pins/raw/${id}`);
    expect(raw.body.data.pin).toMatch(/^\$argon2id\$/);
    expect(raw.body.data.pin).not.toContain("1234");

    const warned = lines.filter((l) => l.level === "warn" && /hiddenFields lists '!pin'/.test(l.message));
    expect(warned).toHaveLength(1);
    expect(warned[0]!.message).toMatch(/^GET \/pins\/raw\/:id: /);
    expect(warned[0]!.message).toMatch(/stored hash goes to everyone who may call this route/);
  });

  it("is not logged again for each request", async () => {
    const { lines, logger } = capture();
    t = await authForge({}, { collections: [withPin("!pin")] }, { logger });
    const id = (await t.client.post("/pins", { label: "l", pin: "1234" })).body.data._id;
    for (let i = 0; i < 3; i++) await t.client.get(`/pins/raw/${id}`);
    expect(lines.filter((l) => /hiddenFields lists/.test(l.message))).toHaveLength(1);
  });
});

describe("a credential of Forge's own models", () => {
  const tokens = (...hiddenFields: string[]): Collection =>
    collection({
      type: "crud", route: "tokens", model: "Token",
      schema: { label: fields.requiredString, tokenHash: { type: String, select: false } } as never,
      validations: { create: { label: z.string(), tokenHash: z.string() } },
      routes: [
        { method: "post", path: "/", handler: "create", auth: "public", validation: "create" },
        { method: "get", path: "/", handler: "readAll", auth: "public" },
        { method: "get", path: "/shown", handler: "readAll", auth: "public", ...shows(...hiddenFields) },
      ],
    });

  it("stays hidden by default", async () => {
    t = await boot(tokens());
    await t.client.post("/tokens", { label: "l", tokenHash: "abc" });
    expect(JSON.stringify((await t.client.get("/tokens")).body)).not.toContain("abc");
  });

  it("can be shown with '!', and the start-up log warns about it", async () => {
    const { lines, logger } = capture();
    t = await authForge({}, { collections: [tokens("!tokenHash")] }, { logger });
    await t.client.post("/tokens", { label: "l", tokenHash: "abc" });
    const res = await t.client.get("/tokens/shown");
    expect(res.body.data[0].tokenHash).toBe("abc");
    expect(lines.some((l) => l.level === "warn" && /hiddenFields lists '!tokenHash'/.test(l.message))).toBe(true);
  });

  it("does not warn about a field that is no credential", async () => {
    const { lines, logger } = capture();
    t = await authForge({}, { collections: [notes()] }, { logger });
    expect(lines.filter((l) => /hiddenFields lists/.test(l.message))).toEqual([]);
  });
});

describe("a handler of your own", () => {
  const own = (): Collection =>
    collection({
      type: "crud", route: "notes", model: "Note", schema, validations,
      routes: [
        { method: "post", path: "/", handler: "create", auth: "public", validation: "create" },
        {
          method: "get", path: "/", auth: "public", ...shows("!internal"),
          handler: async (req, res, ctx) => ctx.services.responses.success(res, { message: "ok", data: await ctx.showDocuments((await ctx.findDocuments(req)).documents) }),
        },
        {
          method: "get", path: "/:id", auth: "public", ...shows("!internal"),
          handler: async (req, res, ctx) => ctx.services.responses.success(res, { message: "ok", data: await ctx.showDocument(await ctx.loadDocument(req)) }),
        },
        {
          method: "get", path: "/:id/closed", auth: "public",
          handler: async (req, res, ctx) => ctx.services.responses.success(res, { message: "ok", data: await ctx.showDocument(await ctx.loadDocument(req)) }),
        },
      ],
    });

  it("finds and loads the field with '!', and shows it", async () => {
    t = await boot(own());
    const id = (await t.client.post("/notes", { title: "t", internal: "for staff" })).body.data._id;
    expect((await t.client.get("/notes")).body.data[0].internal).toBe("for staff");
    expect((await t.client.get(`/notes/${id}`)).body.data.internal).toBe("for staff");
  });

  it("keeps hiding it on a route that does not list it", async () => {
    t = await boot(own());
    const id = (await t.client.post("/notes", { title: "t", internal: "for staff" })).body.data._id;
    expect(JSON.stringify((await t.client.get(`/notes/${id}/closed`)).body)).not.toContain("for staff");
  });
});

describe("startup validation of hiddenFields", () => {
  const withHidden = (hiddenFields: unknown, extra: Partial<Route> = {}): Collection =>
    collection({
      type: "crud", route: "notes", model: "Note", schema, validations,
      routes: [
        { method: "post", path: "/", handler: "create", auth: "public", validation: "create", encryptedFields: ["secret?"], hashedFields: ["pin?"] },
        { method: "get", path: "/", handler: "readAll", auth: "public", config: { hiddenFields: hiddenFields as never }, ...extra },
      ],
    });

  const startError = async (c: Collection) => {
    try {
      t = await boot(c);
    } catch (error) {
      return error as Error & { code?: string; details?: { problems?: string[] } };
    }
    throw new Error("expected startup to fail");
  };

  it("refuses a field that is listed both plain and with '!'", async () => {
    const error = await startError(withHidden(["internal", "!internal"]));
    expect(error.code).toBe("CONFIGURATION_ERROR");
    expect(error.message).toMatch(/GET \/notes\/: 'config\.hiddenFields' lists both 'internal' and '!internal'\. Keep only one of them\./);
  });

  it("refuses '!' on an encrypted field and points to decryptedFields", async () => {
    const error = await startError(withHidden(["!secret"]));
    expect(error.message).toMatch(/'!secret' cannot show an encrypted field\. List 'secret' in 'decryptedFields' to return it as plain text\./);
  });

  it.each([
    ["a string", "internal"],
    ["an object", { internal: true }],
    ["a bare '!'", ["!"]],
    ["an empty name", [""]],
    ["a number", [5]],
  ])("refuses hiddenFields that is %s", async (_label, value) => {
    const error = await startError(withHidden(value));
    expect(error.message).toMatch(/'config\.hiddenFields' must be an array of field names, and a name may start with '!'/);
  });

  it("accepts plain names, '!' names and a mix of them", async () => {
    t = await boot(withHidden(["_id", "note", "!internal", "!__v"]));
    expect(t.forge.collections.find((c) => c.route === "notes")).toBeDefined();
  });

  it("reports every problem of the list together", async () => {
    const error = await startError(withHidden(["internal", "!internal", "!secret"]));
    expect(error.details?.problems).toHaveLength(2);
    expect(error.message).toMatch(/lists both 'internal' and '!internal'/);
    expect(error.message).toMatch(/'!secret' cannot show an encrypted field/);
  });
});
