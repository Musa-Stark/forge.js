import { z } from "zod";
import { afterEach, describe, expect, it } from "vitest";
import { collection, fields, type Action, type Collection } from "../src/index.js";
import type { TestForge } from "../src/testing/index.js";
import { authForge } from "./helpers.js";

let t: TestForge;
afterEach(() => t?.close());

interface Hooks {
  create?: Action[];
  after?: Action[];
  bulk?: Action[];
  update?: Action[];
  removeMany?: Action[];
}

const optional = { title: z.string().min(1).optional(), note: z.string().optional(), status: z.string().optional() };

const notes = (hooks: Hooks = {}): Collection =>
  collection({
    type: "crud", route: "notes", model: "Note",
    schema: { title: fields.requiredString, note: { type: String }, status: { type: String } } as never,
    validations: { create: { title: z.string().min(1), note: z.string().optional(), status: z.string().optional() }, update: optional },
    routes: [
      {
        method: "post", path: "/", handler: "create", auth: "public", validation: "create",
        actions: { before: hooks.create ?? [], ...(hooks.after ? { after: hooks.after } : {}) },
      },
      { method: "post", path: "/bulk", handler: "createBulk", auth: "public", validation: "create", actions: { before: hooks.bulk ?? [] } },
      { method: "patch", path: "/:id", handler: "update", auth: "public", validation: "update", actions: { before: hooks.update ?? [] } },
      { method: "post", path: "/delete-many", handler: "removeMultiple", auth: "public", config: { targetField: "ids" }, actions: { before: hooks.removeMany ?? [] } },
      { method: "get", path: "/", handler: "readAll", auth: "public" },
    ],
  });

const boot = (hooks: Hooks = {}) => authForge({}, { collections: [notes(hooks)] });
const stored = () => t.data.repository("Note").dump();

describe("a before action that returns a body", () => {
  it("replaces the body that the handler validates and saves", async () => {
    t = await boot({ create: [{ customAction: ({ req }) => ({ ...req.body, title: String(req.body.title).toUpperCase() }) }] });
    const res = await t.client.post("/notes", { title: "abc", note: "n" });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ title: "ABC", note: "n" });
    expect(stored()[0]).toMatchObject({ title: "ABC", note: "n" });
  });

  it("replaces the whole body, so a field that the action leaves out is dropped", async () => {
    t = await boot({ create: [{ customAction: ({ req }) => ({ title: req.body.title }) }] });
    await t.client.post("/notes", { title: "abc", note: "dropped" });
    expect(stored()[0]!.title).toBe("abc");
    expect(stored()[0]).not.toHaveProperty("note");
  });

  it("runs before the validation, so it can repair a body that would not pass", async () => {
    t = await boot({ create: [{ customAction: ({ req }) => ({ title: req.body.name }) }] });
    const res = await t.client.post("/notes", { name: "from another form" });
    expect(res.status).toBe(201);
    expect(res.body.data.title).toBe("from another form");
  });

  it("is still checked by the validation of the route afterwards", async () => {
    t = await boot({ create: [{ customAction: () => ({ title: "" }) }] });
    const res = await t.client.post("/notes", { title: "fine" });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe("VALIDATION_FAILED");
    expect(stored()).toHaveLength(0);
  });

  it("cannot add a field that the validation does not list", async () => {
    t = await boot({ create: [{ customAction: ({ req }) => ({ ...req.body, role: "admin", extra: 1 }) }] });
    const res = await t.client.post("/notes", { title: "t" });
    expect(res.status).toBe(201);
    expect(stored()[0]).not.toHaveProperty("role");
    expect(stored()[0]).not.toHaveProperty("extra");
  });

  it("is seen by the next action, which sees the body that the first one returned", async () => {
    const seen: unknown[] = [];
    t = await boot({
      create: [
        { customAction: ({ req }) => { seen.push({ ...req.body }); return { ...req.body, note: "one" }; } },
        { customAction: ({ req }) => { seen.push({ ...req.body }); return { ...req.body, status: "two" }; } },
        { customAction: ({ req }) => { seen.push({ ...req.body }); } },
      ],
    });
    await t.client.post("/notes", { title: "t" });
    expect(seen).toEqual([{ title: "t" }, { title: "t", note: "one" }, { title: "t", note: "one", status: "two" }]);
    expect(stored()[0]).toMatchObject({ title: "t", note: "one", status: "two" });
  });

  it("is also what the after actions find in req.body", async () => {
    const seen: unknown[] = [];
    t = await boot({
      create: [{ customAction: () => ({ title: "replaced" }) }],
      after: [{ customAction: ({ req }) => { seen.push(req.body); } }],
    });
    await t.client.post("/notes", { title: "original" });
    expect(seen).toEqual([{ title: "replaced" }]);
  });

  it("accepts an object without a prototype", async () => {
    t = await boot({ create: [{ customAction: () => Object.assign(Object.create(null), { title: "bare" }) }] });
    expect((await t.client.post("/notes", { title: "x" })).body.data.title).toBe("bare");
  });
});

describe("a before action that returns nothing useful", () => {
  it("keeps the body when it returns nothing", async () => {
    t = await boot({ create: [{ customAction: () => undefined }] });
    expect((await t.client.post("/notes", { title: "same" })).body.data.title).toBe("same");
  });

  it("keeps a body that it changed in place, as it always did", async () => {
    t = await boot({ create: [{ customAction: ({ req }) => { req.body.title = "mutated"; } }] });
    expect((await t.client.post("/notes", { title: "original" })).body.data.title).toBe("mutated");
  });

  it.each([
    ["a string", () => "text"],
    ["a number", () => 5],
    ["true", () => true],
    ["null", () => null],
    ["an array, on a route that is not a bulk route", () => [{ title: "from an array" }]],
    ["a date", () => new Date()],
    ["a map", () => new Map([["title", "from a map"]])],
    ["an instance of a class", () => new (class Draft { title = "from a class"; })()],
    ["a function", () => () => ({ title: "from a function" })],
  ])("keeps the body when it returns %s", async (_label, make) => {
    t = await boot({ create: [{ customAction: () => make() }] });
    const res = await t.client.post("/notes", { title: "kept" });
    expect(res.status).toBe(201);
    expect(res.body.data.title).toBe("kept");
  });

  it("stops the request when it throws, and nothing is saved", async () => {
    t = await boot({ create: [{ customAction: () => { throw new Error("no"); } }] });
    const res = await t.client.post("/notes", { title: "t" });
    expect(res.status).toBe(500);
    expect(stored()).toHaveLength(0);
  });
});

describe("a before action on the other operations", () => {
  it("changes what an update saves", async () => {
    t = await boot({ update: [{ customAction: ({ req }) => ({ ...req.body, status: "edited" }) }] });
    const id = (await t.client.post("/notes", { title: "t" })).body.data._id;
    const res = await t.client.patch(`/notes/${id}`, { title: "new" });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ title: "new", status: "edited" });
    expect(stored()[0]).toMatchObject({ title: "new", status: "edited" });
  });

  it("changes the items of a bulk create when it returns an array", async () => {
    t = await boot({ bulk: [{ customAction: ({ req }) => (req.body as Array<Record<string, unknown>>).map((item) => ({ ...item, status: "bulk" })) }] });
    const res = await t.client.post("/notes/bulk", [{ title: "a" }, { title: "b" }]);
    expect(res.status).toBe(201);
    expect(res.body.data.map((d: any) => d.status)).toEqual(["bulk", "bulk"]);
  });

  it("is refused by a bulk route when it returns an object instead of an array", async () => {
    t = await boot({ bulk: [{ customAction: () => ({ title: "one" }) }] });
    const res = await t.client.post("/notes/bulk", [{ title: "a" }]);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Send a non-empty JSON array.");
    expect(stored()).toHaveLength(0);
  });

  it("can turn what the client sent into the list of ids that a batch delete reads", async () => {
    t = await boot({
      removeMany: [
        {
          customAction: async ({ req, repository }) => {
            const found = await repository!.find({ title: { $in: req.body.titles } });
            return { ids: found.map((doc) => doc._id) };
          },
        },
      ],
    });
    for (const title of ["a", "b", "c"]) await t.client.post("/notes", { title });
    const res = await t.client.post("/notes/delete-many", { titles: ["a", "c"] });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ deleted: 2 });
    expect(stored().map((d) => d.title)).toEqual(["b"]);
  });
});
