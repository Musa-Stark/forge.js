import { z } from "zod";
import { afterEach, describe, expect, it } from "vitest";
import { collection, fields, Forge, type Collection, type ConfigurationError, type Route, type Upload } from "../src/index.js";
import { FakeStorage, InMemoryDataSource, TEST_JWT_SECRET, sample, type TestForge } from "../src/testing/index.js";
import { authForge } from "./helpers.js";

let t: TestForge;
afterEach(() => t?.close());

type Part = [field: string, content: Buffer, type: string, filename?: string];

const form = (parts: Part[] = [], values: Record<string, string> = {}) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.append(name, value);
  for (const [name, content, type, filename = "file.bin"] of parts) data.append(name, new Blob([new Uint8Array(content)], { type }), filename);
  return data;
};

const text = (value: string) => Buffer.from(value, "utf8");
const zip = () => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(24)]);

const entry = (overrides: Partial<Upload> = {}): Upload => ({ paramField: "file", schemaField: "files", type: "raw", ...overrides });

/** A collection with open routes, so the tests are about the files and not about who may upload them. */
const shelf = (routes: Array<Pick<Route, "method" | "path" | "handler"> & Partial<Route>>, route = "shelf"): Collection =>
  collection({
    type: "crud",
    route,
    model: "Shelf",
    schema: { title: { type: String }, files: fields.optionalFileMetaData, scans: fields.optionalFileMetaData } as never,
    validations: { create: { title: z.string().optional() } },
    routes: routes.map((r) => ({ auth: "public" as const, ...r })),
  });

const create = (files: Upload[], path = "/"): Pick<Route, "method" | "path" | "handler"> & Partial<Route> => ({
  method: "post",
  path,
  handler: "create",
  validation: "create",
  files,
});

/** Boots an app that must not start, and returns what it said. */
const failsToStart = async (collections: Collection[], extra: Record<string, unknown> = {}, deps: Parameters<typeof authForge>[2] = {}) => {
  try {
    t = await authForge({}, { collections, ...extra }, deps);
  } catch (error) {
    return error as ConfigurationError;
  }
  throw new Error("The app was expected to refuse to start.");
};

describe("storage providers by name", () => {
  it("stores the files of a route with the provider that the route names", async () => {
    const cloud = new FakeStorage();
    const s3 = new FakeStorage("s3");
    t = await authForge({}, { collections: [shelf([create([entry({ provider: "s3" })])])] }, { storageProviders: [cloud, s3] });

    const res = await t.client.post("/shelf", undefined, { form: form([["file", sample.pdf(), "application/pdf", "a.pdf"]]) });
    expect(res.status).toBe(201);
    expect(s3.files.size).toBe(1);
    expect(cloud.files.size).toBe(0);
    expect(t.data.repository("Shelf").dump()[0]!.files).toHaveLength(1);
  });

  it("removes a file from the provider that holds it when the request fails after storing", async () => {
    const cloud = new FakeStorage();
    const s3 = new FakeStorage("s3");
    const covers = entry({ paramField: "cover", schemaField: "files", type: "image" });
    const scans = entry({ paramField: "scan", schemaField: "scans", provider: "s3", multiple: true });
    t = await authForge({}, {
      collections: [shelf([create([covers]), { method: "post", path: "/:id/attach", handler: "addFile", files: [covers, scans] }])],
    }, { storageProviders: [cloud, s3] });

    const made = await t.client.post("/shelf", undefined, { form: form([["cover", sample.png(), "image/png"]]) });
    const id = made.body.data._id as string;
    expect(cloud.files.size).toBe(1);

    // The cover slot is taken, so the request is refused after both new files were stored.
    const res = await t.client.post(`/shelf/${id}/attach`, undefined, {
      form: form([["cover", sample.jpeg(), "image/jpeg"], ["scan", sample.pdf(), "application/pdf"]]),
    });
    expect(res.status).toBe(409);
    expect(cloud.files.size).toBe(1);
    expect(s3.files.size).toBe(0);
    expect(s3.removed).toHaveLength(1);
    expect(cloud.removed).toHaveLength(1);
  });

  it("tells which providers are registered", async () => {
    t = await authForge({}, { collections: [shelf([create([entry()])])] }, { storageProviders: [new FakeStorage(), new FakeStorage("s3")] });
    const { uploads } = t.forge.services;
    expect(uploads.names()).toEqual(["cloudinary", "s3"]);
    expect(uploads.has("s3")).toBe(true);
    expect(uploads.has("gcs")).toBe(false);
    expect(uploads.has()).toBe(true);
  });

  it("refuses to start when a route names a provider that is not registered, and lists the ones that are", async () => {
    const error = await failsToStart([shelf([create([entry({ provider: "s3" })])])]);
    expect(error.code).toBe("CONFIGURATION_ERROR");
    expect(error.message).toContain("POST /shelf/: 'files' stores 'file' with the 's3' storage provider, which is not available.");
    expect(error.message).toContain("Pass a StorageProvider named 's3'");
    expect(error.message).toContain("Registered: cloudinary.");
  });

  it("accepts a provider that is registered after the Forge is created and before it is built", () => {
    const forge = new Forge(
      { ENV: "test", port: 0, isOffline: true, jwtSecret: TEST_JWT_SECRET, collections: [shelf([create([entry({ provider: "s3" })])])] },
      { dataSource: new InMemoryDataSource(), storageProviders: [] },
    );
    expect(() => forge.build()).toThrow(/'s3' storage provider, which is not available/);
    expect(forge.services.uploads.has("s3")).toBe(false);

    const again = new Forge(
      { ENV: "test", port: 0, isOffline: true, jwtSecret: TEST_JWT_SECRET, collections: [shelf([create([entry({ provider: "s3" })])])] },
      { dataSource: new InMemoryDataSource(), storageProviders: [] },
    );
    again.services.uploads.register(new FakeStorage("s3"));
    expect(() => again.build()).not.toThrow();
  });

  it("refuses a provider that is not a name", async () => {
    const error = await failsToStart([shelf([create([entry({ provider: "" })])])]);
    expect(error.message).toContain("has a 'provider' that is not a name");
  });

  it("refuses one schema field that two routes keep with different providers", async () => {
    const error = await failsToStart(
      [shelf([create([entry({ provider: "s3" })]), { method: "post", path: "/:id/more", handler: "addFile", files: [entry()] }])],
      {},
      { storageProviders: [new FakeStorage(), new FakeStorage("s3")] },
    );
    expect(error.message).toContain("POST /shelf/:id/more: 'files' stores 'files' with 'cloudinary', but another route of this collection stores it with 's3'.");
    // Only the later route is reported: the first one is the one that the others have to agree with.
    expect(error.message).not.toContain("POST /shelf/: 'files' stores 'files' with");
  });

  it("lets two routes keep one field with the same provider, and two fields with different ones", async () => {
    const cloud = new FakeStorage();
    const s3 = new FakeStorage("s3");
    t = await authForge({}, {
      collections: [shelf([create([entry(), entry({ paramField: "scan", schemaField: "scans", provider: "s3" })]), { method: "post", path: "/:id/more", handler: "addFile", files: [entry()] }])],
    }, { storageProviders: [cloud, s3] });
    expect((await t.client.post("/shelf", undefined, { form: form([["file", sample.pdf(), "application/pdf"], ["scan", sample.pdf(), "application/pdf"]]) })).status).toBe(201);
    expect(cloud.files.size).toBe(1);
    expect(s3.files.size).toBe(1);
  });
});

describe("the Cloudinary settings", () => {
  it("are not needed when the app brings its own provider named cloudinary", async () => {
    t = await authForge({}, { collections: [shelf([create([entry()])])] });
    expect(t.forge.config.cloudinary.apiKey).toBeUndefined();
    expect((await t.client.post("/shelf", undefined, { form: form([["file", sample.pdf(), "application/pdf"]]) })).status).toBe(201);
  });

  it("are needed when a route uses cloudinary and the providers of the app have another name", async () => {
    const error = await failsToStart([shelf([create([entry()])])], {}, { storageProviders: [new FakeStorage("s3")] });
    expect(error.message).toContain("cloudinaryAPIKey, cloudinaryAPISecret and cloudinaryCloudName are required");
  });

  it("set Cloudinary up next to the providers of the app, so one app can use both", async () => {
    const keys = { cloudinaryAPIKey: "k", cloudinaryAPISecret: "s", cloudinaryCloudName: "c" };
    const s3 = new FakeStorage("s3");
    const own = [s3];
    t = await authForge({}, { collections: [shelf([create([entry({ provider: "s3" }), entry({ paramField: "scan", schemaField: "scans" })])])], ...keys }, { storageProviders: own });
    expect(t.forge.services.uploads.names()).toEqual(["s3", "cloudinary"]);
    expect(t.forge.services.uploads.provider("cloudinary")).not.toBe(s3);
    expect(own).toEqual([s3]);
  });

  it("do not replace a provider of the app that is named cloudinary", async () => {
    const keys = { cloudinaryAPIKey: "k", cloudinaryAPISecret: "s", cloudinaryCloudName: "c" };
    const own = new FakeStorage();
    t = await authForge({}, { collections: [shelf([create([entry()])])], ...keys }, { storageProviders: [own] });
    expect(t.forge.services.uploads.names()).toEqual(["cloudinary"]);
    expect(t.forge.services.uploads.provider("cloudinary")).toBe(own);
    expect((await t.client.post("/shelf", undefined, { form: form([["file", sample.pdf(), "application/pdf"]]) })).status).toBe(201);
    expect(own.files.size).toBe(1);
  });

  it("explain how to set Cloudinary up when a route needs it and neither the settings nor a provider exist", async () => {
    const forge = new Forge(
      { ENV: "test", port: 0, isOffline: true, jwtSecret: TEST_JWT_SECRET, cloudinaryAPIKey: "k", cloudinaryAPISecret: "s", cloudinaryCloudName: "c", collections: [] },
      { dataSource: new InMemoryDataSource(), storageProviders: [new FakeStorage("s3")] },
    );
    expect(forge.services.uploads.names()).toEqual(["s3", "cloudinary"]);
    const bare = new Forge(
      { ENV: "test", port: 0, isOffline: true, jwtSecret: TEST_JWT_SECRET, collections: [] },
      { dataSource: new InMemoryDataSource(), storageProviders: [new FakeStorage("s3")] },
    );
    let thrown: ConfigurationError | undefined;
    try {
      bare.services.uploads.provider("cloudinary");
    } catch (error) {
      thrown = error as ConfigurationError;
    }
    expect(thrown?.message).toBe("The 'cloudinary' storage provider is not available.");
    expect(thrown?.hint).toBe("Set cloudinaryAPIKey, cloudinaryAPISecret and cloudinaryCloudName, or pass your own StorageProvider named 'cloudinary'. Registered: s3.");
  });
});

describe("a request that is not valid multipart", () => {
  const post = (body: string, contentType = "multipart/form-data; boundary=xyz") =>
    t.client.post("/shelf", body, { headers: { "content-type": contentType } });

  it("answers 400 UPLOAD_FAILED when the body stops before the closing boundary", async () => {
    t = await authForge({}, { collections: [shelf([create([entry()])])] });
    const res = await post('--xyz\r\nContent-Disposition: form-data; name="title"\r\n\r\nhello');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("UPLOAD_FAILED");
    expect(res.body.message).toBe("The multipart request could not be read.");
    expect(res.body.hint).toContain("multipart/form-data");
  });

  it("answers 400 UPLOAD_FAILED when the Content-Type has no boundary", async () => {
    t = await authForge({}, { collections: [shelf([create([entry()])])] });
    const res = await post("whatever", "multipart/form-data");
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("UPLOAD_FAILED");
  });

  it("does not leak the reader's own message or a stack to the client", async () => {
    t = await authForge({}, { collections: [shelf([create([entry()])])] });
    const res = await post('--xyz\r\nContent-Disposition: form-data; name="title"\r\n\r\nhello');
    expect(JSON.stringify(res.body)).not.toMatch(/Unexpected end of form|Boundary not found|at .*\.js/);
  });

  it("still reports the limits and the types in their own words", async () => {
    t = await authForge({}, { uploadMaxFileSize: 20, collections: [shelf([create([entry()])])] });
    const tooBig = await t.client.post("/shelf", undefined, { form: form([["file", Buffer.concat([sample.pdf(), Buffer.alloc(100)]), "application/pdf"]]) });
    expect(tooBig.status).toBe(413);
    expect(tooBig.body.code).toBe("UPLOAD_TOO_LARGE");

    const wrongType = await t.client.post("/shelf", undefined, { form: form([["file", text("hello there"), "text/plain"]]) });
    expect(wrongType.status).toBe(415);
    expect(wrongType.body.code).toBe("UPLOAD_INVALID_TYPE");

    const wrongField = await t.client.post("/shelf", undefined, { form: form([["other", sample.pdf(), "application/pdf"]]) });
    expect(wrongField.status).toBe(400);
    expect(wrongField.body.code).toBe("UPLOAD_FIELD_NOT_FOUND");
  });
});

describe("updateFile", () => {
  const docs = entry({ multiple: true });
  const library = () =>
    shelf([
      create([docs]),
      { method: "patch", path: "/:id/swap", handler: "updateFile", files: [docs] },
    ]);

  const start = async () => {
    t = await authForge({}, { collections: [library()] });
    const made = await t.client.post("/shelf", undefined, { form: form([["file", sample.pdf(), "application/pdf", "one.pdf"]]) });
    const doc = made.body.data;
    return { id: doc._id as string, fileId: doc.files[0]._id as string };
  };

  it("replaces one stored file with one new file", async () => {
    const { id, fileId } = await start();
    const res = await t.client.patch(`/shelf/${id}/swap`, undefined, { form: form([["file", sample.pdf(), "application/pdf", "two.pdf"]], { fileId }) });
    expect(res.status).toBe(200);
    expect(res.body.data.files).toHaveLength(1);
    expect(t.storage.files.size).toBe(1);
  });

  it("refuses two files, instead of storing the second without saving it anywhere", async () => {
    const { id, fileId } = await start();
    const before = [...t.storage.files.keys()];

    const res = await t.client.patch(`/shelf/${id}/swap`, undefined, {
      form: form([["file", sample.pdf(), "application/pdf", "a.pdf"], ["file", sample.pdf(), "application/pdf", "b.pdf"]], { fileId }),
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("UPLOAD_TOO_MANY_FILES");
    expect(res.body.message).toBe("Send one file in 'file' to replace a file. 2 were sent.");
    expect(res.body.hint).toContain("addFile");

    // Nothing was stored and nothing was removed: the old file is still the one that the document has.
    expect([...t.storage.files.keys()]).toEqual(before);
    expect(t.storage.removed).toEqual([]);
    expect(t.data.repository("Shelf").dump()[0]!.files).toHaveLength(1);
  });

  it("finds the file when its id is written with capital letters", async () => {
    const { id, fileId } = await start();
    const res = await t.client.patch(`/shelf/${id}/swap`, undefined, { form: form([["file", sample.pdf(), "application/pdf"]], { fileId: fileId.toUpperCase() }) });
    expect(res.status).toBe(200);
    expect(t.storage.removed).toHaveLength(1);
  });

  it("is not changed by form fields that are named like a path into the prototype", async () => {
    const { id, fileId } = await start();
    const res = await t.client.patch(`/shelf/${id}/swap`, undefined, {
      form: form([["file", sample.pdf(), "application/pdf"]], { fileId, "__proto__[polluted]": "yes", "constructor[prototype][polluted]": "yes" }),
    });
    expect(res.status).toBe(200);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(Object.prototype)).toEqual([]);
  });

  it("still answers 404 for an unknown file before it looks at the files that were sent", async () => {
    const { id } = await start();
    const res = await t.client.patch(`/shelf/${id}/swap`, undefined, {
      form: form([["file", sample.pdf(), "application/pdf"], ["file", sample.pdf(), "application/pdf"]], { fileId: "c".repeat(24) }),
    });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("FILE_NOT_FOUND");
  });
});

describe("deleteFile", () => {
  it("finds the file when its id is written with capital letters", async () => {
    t = await authForge({}, {
      collections: [shelf([create([entry({ multiple: true })]), { method: "delete", path: "/:id/remove", handler: "deleteFile", files: [entry({ multiple: true })] }])],
    });
    const made = await t.client.post("/shelf", undefined, { form: form([["file", sample.pdf(), "application/pdf"]]) });
    const fileId = made.body.data.files[0]._id as string;

    const res = await t.client.delete(`/shelf/${made.body.data._id}/remove`, { fileId: fileId.toUpperCase() });
    expect(res.status).toBe(200);
    expect(res.body.data.files).toEqual([]);
    expect(t.storage.files.size).toBe(0);
  });
});

describe("a file with no recognisable signature", () => {
  const route = (path: string, allowedMimeTypes?: string[]) => create([entry(allowedMimeTypes ? { allowedMimeTypes } : {})], path);
  const papers = () =>
    shelf([
      route("/pdf"),
      route("/text", ["text/plain"]),
      route("/page", ["text/html"]),
      route("/json", ["application/json"]),
      route("/office", ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"]),
      route("/archive", ["application/zip"]),
      route("/svg", ["image/svg+xml"]),
    ]);
  const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

  const send = (path: string, content: Buffer, type: string, filename = "upload.bin") =>
    t.client.post(`/shelf${path}`, undefined, { form: form([["file", content, type, filename]]) });

  /** Sends a file that must be refused with 415, and checks that it left nothing behind: not in storage, not in the database. */
  const refuses = async (path: string, content: Buffer, type: string, filename?: string) => {
    const files = t.storage.files.size;
    const documents = t.data.repository("Shelf").dump().length;
    const res = await send(path, content, type, filename);
    expect(res.status).toBe(415);
    expect(res.body.code).toBe("UPLOAD_INVALID_TYPE");
    expect(t.storage.files.size).toBe(files);
    expect(t.data.repository("Shelf").dump()).toHaveLength(documents);
    return res;
  };

  const boot = async () => {
    t = await authForge({}, { collections: [papers()] });
  };

  describe("claiming to be a PDF", () => {
    it("accepts a real PDF", async () => {
      await boot();
      expect((await send("/pdf", sample.pdf(), "application/pdf", "a.pdf")).status).toBe(201);
    });

    it("refuses words with a PDF type, which used to be stored unchecked", async () => {
      await boot();
      const res = await refuses("/pdf", text("just some words, and not a PDF at all"), "application/pdf", "fake.pdf");
      expect(res.body.message).toBe("The content of 'fake.pdf' does not match an allowed file type.");
      expect(res.body.hint).toContain("only as text");
    });

    it("refuses a page, a script, a program and an archive with a PDF type", async () => {
      await boot();
      await refuses("/pdf", text("<html><script>alert(1)</script></html>"), "application/pdf");
      await refuses("/pdf", text("#!/bin/sh\nrm -rf /\n"), "application/pdf");
      await refuses("/pdf", zip(), "application/pdf");
      await refuses("/pdf", sample.png(), "application/pdf");
    });
  });

  describe("plain text", () => {
    it("accepts text, including a file shorter than the signature check", async () => {
      await boot();
      expect((await send("/text", text("first line\nsecond line\r\n\ttabbed\n"), "text/plain", "notes.txt")).status).toBe(201);
      expect((await send("/text", text("hi"), "text/plain", "tiny.txt")).status).toBe(201);
      expect((await send("/text", text("naïve café — 日本語\n"), "text/plain", "utf8.txt")).status).toBe(201);
      expect(t.storage.files.size).toBe(3);
    });

    it("refuses bytes that do not occur in text", async () => {
      await boot();
      await refuses("/text", Buffer.from([0x68, 0x69, 0x00, 0x01, 0x02, 0x68, 0x69, 0x68, 0x69, 0x68, 0x69, 0x68, 0x69]), "text/plain");
      await refuses("/text", Buffer.concat([text("looks fine at first "), Buffer.from([0x00]), text(" but is not")]), "text/plain");
    });

    it("refuses a page that is called a text file", async () => {
      await boot();
      await refuses("/text", text("<!DOCTYPE html><html><body>hi</body></html>"), "text/plain");
      await refuses("/text", text("  \n\t<script>alert(1)</script>"), "text/plain");
      await refuses("/text", text("<SVG onload=alert(1)></SVG>"), "text/plain");
      await refuses("/text", text('<?xml version="1.0"?><x/>'), "text/plain");
      await refuses("/text", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), text("<html></html>")]), "text/plain");
    });

    it("accepts text that only mentions markup", async () => {
      await boot();
      expect((await send("/text", text("Use the <script> tag with care.\n"), "text/plain")).status).toBe(201);
    });

    it("refuses a real file of another kind with a text type", async () => {
      await boot();
      await refuses("/text", sample.png(), "text/plain");
      await refuses("/text", zip(), "text/plain");
      await refuses("/text", sample.pdf(), "text/plain");
    });
  });

  describe("a type that holds markup or data", () => {
    it("accepts a page when text/html is allowed, and still refuses binary content", async () => {
      await boot();
      expect((await send("/page", text("<!doctype html><title>t</title><p>hi</p>"), "text/html", "a.html")).status).toBe(201);
      await refuses("/page", Buffer.concat([text("<html>"), Buffer.alloc(16)]), "text/html");
    });

    it("refuses an SVG image even when image/svg+xml is allowed, because a browser runs the script that it may hold", async () => {
      await boot();
      const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>';
      const res = await refuses("/svg", text(svg), "image/svg+xml", "logo.svg");
      expect(res.body.message).toBe("The content of 'logo.svg' does not match an allowed file type.");
      await refuses("/svg", text(`${svg}<script>alert(1)</script>`), "image/svg+xml", "evil.svg");
    });

    it("accepts JSON when application/json is allowed", async () => {
      await boot();
      expect((await send("/json", text('{"a":1,"b":[true,null]}'), "application/json", "a.json")).status).toBe(201);
      await refuses("/json", sample.pdf(), "application/json");
    });
  });

  describe("formats that are a ZIP archive", () => {
    it("accepts a Word file, which starts like any ZIP file", async () => {
      await boot();
      expect((await send("/office", zip(), DOCX, "report.docx")).status).toBe(201);
    });

    it("refuses a PDF, an image and words sent as a Word file", async () => {
      await boot();
      await refuses("/office", sample.pdf(), DOCX);
      await refuses("/office", sample.png(), DOCX);
      await refuses("/office", text("not a Word file"), DOCX);
    });

    it("accepts a ZIP file where a ZIP file is allowed, and refuses it where it is not", async () => {
      await boot();
      expect((await send("/archive", zip(), "application/zip", "a.zip")).status).toBe(201);
      await refuses("/pdf", zip(), "application/pdf");
    });
  });
});

describe("images and videos", () => {
  it("must still be recognisable, so words with an image type are refused", async () => {
    t = await authForge({}, { collections: [shelf([create([entry({ type: "image" })])])] });
    const res = await t.client.post("/shelf", undefined, { form: form([["file", text("plain words that are not an image"), "image/png", "x.png"]]) });
    expect(res.status).toBe(415);
    expect(res.body.message).toBe("'x.png' is not a valid image file.");
  });
});
