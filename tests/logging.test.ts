import { afterEach, describe, expect, it } from "vitest";
import { Logger, type LogLevel, type LogSink } from "../src/index.js";
import { createTestForge, type TestForge } from "../src/testing/index.js";

let t: TestForge | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

interface Line {
  level: string;
  message: string;
  meta: Record<string, unknown> | undefined;
}

/** A logger that keeps every line it receives. */
const capture = (level: LogLevel = "debug") => {
  const lines: Line[] = [];
  const sink: LogSink = { write: (lvl, message, meta) => void lines.push({ level: lvl, message, meta }) };
  return { lines, logger: new Logger(level, sink) };
};

describe("the logger can be replaced", () => {
  it("is exported, and a Forge uses the one it is given", async () => {
    const { lines, logger } = capture();
    t = await createTestForge({}, { logger });
    await t.client.get("/health");
    expect(lines.some((l) => l.level === "debug" && l.message.startsWith("Mounted "))).toBe(true);
  });

  it("drops lines below its level", () => {
    const { lines, logger } = capture("warn");
    logger.debug("d");
    logger.info("i");
    logger.warn("w");
    logger.error("e");
    expect(lines.map((l) => l.level)).toEqual(["warn", "error"]);
  });
});

describe("error logging", () => {
  it("logs a 5xx at error level with the request id, code, status and the stack of the original error", async () => {
    const { lines, logger } = capture();
    t = await createTestForge(
      {
        collections: [
          {
            type: "crud",
            route: "x",
            model: "X",
            schema: {},
            routes: [{ method: "get", path: "/", handler: "readAll", auth: "public", actions: { before: [{ customAction: () => { throw new Error("db password is hunter2"); } }] } }],
          },
        ],
      },
      { logger },
    );
    const res = await t.client.get("/x");

    // The client gets a generic message. The log keeps the real cause.
    expect(res.body.message).toBe("Something went wrong.");
    const line = lines.find((l) => l.level === "error");
    expect(line?.message).toBe("GET /api/v1/x → 500 INTERNAL_ERROR: Something went wrong.");
    expect(line?.meta).toMatchObject({ requestId: res.body.requestId, code: "INTERNAL_ERROR", status: 500 });
    expect(String(line?.meta?.stack)).toContain("db password is hunter2");
  });

  it("logs a 4xx at debug level only, so a logger at info level (the production default) stays quiet", async () => {
    const debug = capture("debug");
    t = await createTestForge({}, { logger: debug.logger });
    const res = await t.client.get("/nope");
    const line = debug.lines.find((l) => l.message.includes("ROUTE_NOT_FOUND"));
    expect(line).toMatchObject({ level: "debug", message: "GET /api/v1/nope → 404 ROUTE_NOT_FOUND" });
    expect(line?.meta).toMatchObject({ requestId: res.body.requestId, code: "ROUTE_NOT_FOUND", status: 404 });
    await t.close();

    const info = capture("info");
    t = await createTestForge({}, { logger: info.logger });
    await t.client.get("/nope");
    expect(info.lines.filter((l) => l.message.includes("ROUTE_NOT_FOUND"))).toHaveLength(0);
  });
});
