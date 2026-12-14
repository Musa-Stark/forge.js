import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { TestClient } from "../src/testing/index.js";

let server: Server | undefined;
afterEach(
  () =>
    new Promise<void>((resolve) => {
      const open = server;
      server = undefined;
      open ? open.close(() => resolve()) : resolve();
    }),
);

/**
 * A server with two jobs. `GET /set?c=...` answers with every `c` as a `Set-Cookie` header, and any other path
 * answers with the `Cookie` header that it received. So a test sets cookies and then asks what a request would carry.
 */
const start = async (): Promise<TestClient> => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/set") res.setHeader("set-cookie", url.searchParams.getAll("c"));
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ cookie: req.headers.cookie ?? null }));
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return new TestClient(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`);
};

const setCookies = (client: TestClient, ...lines: string[]) =>
  client.get(`/set?${lines.map((line) => `c=${encodeURIComponent(line)}`).join("&")}`);

/** The Cookie header that a request to `path` carries. */
const sentTo = async (client: TestClient, path: string): Promise<string | null> => (await client.get(path)).body.cookie;

describe("TestClient cookie jar", () => {
  it("sends a cookie to the path in its Path attribute and to the paths below it, and to no other", async () => {
    const client = await start();
    await setCookies(client, "a=1; Path=/api/v1/auth");

    expect(await sentTo(client, "/api/v1/auth")).toBe("a=1");
    expect(await sentTo(client, "/api/v1/auth/")).toBe("a=1");
    expect(await sentTo(client, "/api/v1/auth/refresh-token")).toBe("a=1");
    expect(await sentTo(client, "/api/v1/auth/refresh-token?x=1")).toBe("a=1");
    // A name that merely starts with the same letters is another path.
    expect(await sentTo(client, "/api/v1/authors")).toBeNull();
    expect(await sentTo(client, "/api/v1")).toBeNull();
    expect(await sentTo(client, "/")).toBeNull();
  });

  it("matches a Path that ends with a slash only below it", async () => {
    const client = await start();
    await setCookies(client, "b=1; Path=/shop/");
    expect(await sentTo(client, "/shop/cart")).toBe("b=1");
    expect(await sentTo(client, "/shop")).toBeNull();
  });

  it("sends a cookie without a Path attribute to every path", async () => {
    const client = await start();
    await setCookies(client, "c=1");
    expect(await sentTo(client, "/")).toBe("c=1");
    expect(await sentTo(client, "/any/where")).toBe("c=1");
  });

  it("keeps one cookie for each name and path, and sends the most specific path first", async () => {
    const client = await start();
    await setCookies(client, "t=general; Path=/", "t=special; Path=/api/v1/auth/refresh-token");

    expect(await sentTo(client, "/api/v1/auth/refresh-token")).toBe("t=special; t=general");
    expect(await sentTo(client, "/other")).toBe("t=general");
    expect(client.cookies).toEqual({ t: "special" });
  });

  it("replaces the cookie of the same name and path, and keeps the other paths", async () => {
    const client = await start();
    await setCookies(client, "t=one; Path=/a", "t=other; Path=/b");
    await setCookies(client, "t=two; Path=/a");
    expect(await sentTo(client, "/a")).toBe("t=two");
    expect(await sentTo(client, "/b")).toBe("t=other");
  });

  it("deletes only the cookie whose name and path match, as a browser does", async () => {
    const client = await start();
    await setCookies(client, "t=1; Path=/a");

    await setCookies(client, "t=; Path=/b; Expires=Thu, 01 Jan 1970 00:00:00 GMT");
    expect(await sentTo(client, "/a")).toBe("t=1");
    await setCookies(client, "t=; Path=/; Max-Age=0");
    expect(await sentTo(client, "/a")).toBe("t=1");

    await setCookies(client, "t=; Path=/a; Expires=Thu, 01 Jan 1970 00:00:00 GMT");
    expect(await sentTo(client, "/a")).toBeNull();
  });

  it.each([
    ["Max-Age=0", "u=1; Path=/; Max-Age=0"],
    ["a negative Max-Age", "u=1; Path=/; Max-Age=-1"],
    ["an Expires in the past", "u=1; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT"],
    ["an empty value", "u=; Path=/"],
  ])("does not keep a cookie that arrives with %s", async (_label, line) => {
    const client = await start();
    await setCookies(client, line);
    expect(client.cookies).toEqual({});
    expect(await sentTo(client, "/")).toBeNull();
  });

  it("keeps a cookie with an Expires in the future", async () => {
    const client = await start();
    await setCookies(client, `u=1; Path=/; Expires=${new Date(Date.now() + 3_600_000).toUTCString()}`);
    expect(await sentTo(client, "/")).toBe("u=1");
  });

  it("keeps an equals sign inside a value", async () => {
    const client = await start();
    await setCookies(client, "jwt=a.b.c==; Path=/");
    expect(client.cookies).toEqual({ jwt: "a.b.c==" });
    expect(await sentTo(client, "/")).toBe("jwt=a.b.c==");
  });

  it("reads several Set-Cookie headers of one response", async () => {
    const client = await start();
    await setCookies(client, "a=1; Path=/", "b=2; Path=/x", "c=3; Path=/x/y");
    expect(client.cookies).toEqual({ a: "1", b: "2", c: "3" });
    expect(await sentTo(client, "/x/y")).toBe("c=3; b=2; a=1");
  });

  it("setCookie puts a cookie on the whole API and replaces every cookie of that name", async () => {
    const client = await start();
    await setCookies(client, "t=one; Path=/a", "t=two; Path=/b");
    client.setCookie("t", "manual");
    expect(await sentTo(client, "/a")).toBe("t=manual");
    expect(await sentTo(client, "/b")).toBe("t=manual");
    expect(await sentTo(client, "/c")).toBe("t=manual");
  });

  it("clearCookies empties the jar, and noCookies sends a request without it", async () => {
    const client = await start();
    await setCookies(client, "a=1; Path=/");
    expect((await client.get("/x", { noCookies: true })).body.cookie).toBeNull();
    expect(await sentTo(client, "/x")).toBe("a=1");
    client.clearCookies();
    expect(client.cookies).toEqual({});
    expect(await sentTo(client, "/x")).toBeNull();
  });

  it("gives every client a jar of its own", async () => {
    const first = await start();
    const second = new TestClient((first as unknown as { baseUrl: string }).baseUrl);
    await setCookies(first, "a=1; Path=/");
    expect(await sentTo(second, "/")).toBeNull();
  });
});
