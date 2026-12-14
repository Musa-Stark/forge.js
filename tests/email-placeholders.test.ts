import { z } from "zod";
import { afterEach, describe, expect, it } from "vitest";
import { collection, type EmailAction, type EmailActionTemplate, type PlaceholderValue } from "../src/index.js";
import type { TestForge } from "../src/testing/index.js";
import { authForge } from "./helpers.js";

let t: TestForge;
afterEach(() => t?.close());

/**
 * The first group is about the compiler: `tsc -p tsconfig.json` checks the tests, so a `@ts-expect-error` line that stops being an
 * error fails the build. The second group runs the same kind of configuration inside a request.
 */
describe("the placeholders of an e-mail action, as the compiler sees them", () => {
  it("accept a plain value or a function for every placeholder, async ones included", () => {
    const twoFactor: EmailActionTemplate = {
      name: "two-factor-code",
      twoFactorCode: {
        otpCode: (ctx) => String(ctx.user?._id),
        userName: "Ada Lovelace",
        expiryMinutes: async () => 10,
        userEmail: (ctx) => `${ctx.user?._id}@example.com`,
      },
    };
    const invoice: EmailActionTemplate = {
      name: "invoice",
      invoice: {
        invoiceNumber: () => "INV-1",
        invoiceAmount: async (ctx) => String(ctx.item),
        userName: (ctx) => String(ctx.req.body?.name ?? "there"),
        invoiceDate: "current-date",
        invoiceDueDate: () => "current-date",
        invoiceUrl: "https://example.com/invoices/1",
        userEmail: "ada@example.com",
      },
    };
    expect(twoFactor.name).toBe("two-factor-code");
    expect(invoice.name).toBe("invoice");
  });

  it("take any text as the name of the person, and still suggest 'there'", () => {
    const names: Array<EmailActionTemplate["welcome"] extends infer W ? (W extends { userName: infer N } ? N : never) : never> = [
      "there",
      "Ada",
      "Ada Lovelace <ada@example.com>",
      "",
      () => "Ada",
    ];
    expect(names).toHaveLength(5);
  });

  it("refuse a value of the wrong type, and a function that returns one", () => {
    const wrongValue: EmailActionTemplate = {
      name: "two-factor-code",
      // @ts-expect-error expiryMinutes is a number, not text
      twoFactorCode: { otpCode: "1", userName: "x", expiryMinutes: "ten", userEmail: "a@b.co" },
    };
    const wrongReturn: EmailActionTemplate = {
      name: "two-factor-code",
      // @ts-expect-error the function has to return what the placeholder holds: text for otpCode
      twoFactorCode: { otpCode: () => 123456, userName: "x", expiryMinutes: 5, userEmail: "a@b.co" },
    };
    expect([wrongValue, wrongReturn]).toHaveLength(2);
  });

  it("refuse a placeholder that does not exist, one that Forge fills in, and one that is missing", () => {
    const unknown: EmailActionTemplate = {
      name: "two-factor-code",
      // @ts-expect-error there is no placeholder called colour
      twoFactorCode: { otpCode: "1", userName: "x", expiryMinutes: 5, userEmail: "a@b.co", colour: "red" },
    };
    const filledIn: EmailActionTemplate = {
      name: "two-factor-code",
      // @ts-expect-error companyName comes from builtinConfig.email, not from the action
      twoFactorCode: { otpCode: "1", userName: "x", expiryMinutes: 5, userEmail: "a@b.co", companyName: "Acme" },
    };
    const missing: EmailActionTemplate = {
      name: "two-factor-code",
      // @ts-expect-error expiryMinutes is missing
      twoFactorCode: { otpCode: "1", userName: "x", userEmail: "a@b.co" },
    };
    expect([unknown, filledIn, missing]).toHaveLength(3);
  });

  it("export the type of one placeholder, so a helper can return it", () => {
    const code: PlaceholderValue<string> = (ctx) => String(ctx.operation);
    const minutes: PlaceholderValue<number> = 5;
    const action: EmailAction["emailAction"] = {
      from: "system-email-sender",
      to: "ada@example.com",
      type: "template",
      subject: "Code",
      template: { name: "two-factor-code", twoFactorCode: { otpCode: code, userName: "Ada", expiryMinutes: minutes, userEmail: "ada@example.com" } },
    };
    expect(action.type).toBe("template");
  });
});

describe("function placeholders inside a request", () => {
  it("are worked out when the e-mail is sent, from the request and the saved document, and are escaped like any value", async () => {
    const seen: string[] = [];
    t = await authForge({}, {
      collections: [collection({
        type: "crud", route: "events", model: "Event", schema: { title: { type: String } } as never,
        validations: { create: { title: z.string() } },
        routes: [{
          method: "post", path: "/", handler: "create", auth: "public", validation: "create",
          actions: {
            after: [{
              emailAction: {
                from: "system-email-sender",
                to: (ctx) => String(ctx.req.body.notify),
                type: "template",
                subject: (ctx) => `New event: ${String(ctx.req.body.title)}`,
                template: {
                  name: "notification",
                  notification: {
                    userName: "Ada <b>Lovelace</b>",
                    notificationTitle: (ctx) => `Event "${String((ctx.item as { title?: string }).title)}" was created`,
                    notificationSummary: async (ctx) => {
                      await Promise.resolve();
                      seen.push(ctx.operation);
                      return String(ctx.req.body.title).toUpperCase();
                    },
                    notificationBody: () => "Sync function",
                    notificationUrl: (ctx) => `https://example.com/events/${String((ctx.item as { _id?: string })._id)}`,
                    userEmail: (ctx) => String(ctx.req.body.notify),
                  },
                },
              },
            }],
          },
        }],
      })],
    });

    const res = await t.client.post("/events", { title: "Launch", notify: "ops@example.com" });
    expect(res.status).toBe(201);
    const sent = t.email.lastTo("ops@example.com");
    expect(sent?.subject).toBe("New event: Launch");

    const html = sent!.html;
    expect(html).toContain("Event &quot;Launch&quot; was created");
    expect(html).toContain("LAUNCH");
    expect(html).toContain("Sync function");
    expect(html).toContain(`https://example.com/events/${res.body.data._id}`);
    // The name is a plain value. Markup in it is escaped, like the result of a function would be.
    expect(html).toContain("Ada &lt;b&gt;Lovelace&lt;/b&gt;");
    expect(html).not.toContain("<b>Lovelace</b>");
    expect(seen).toEqual(["create"]);
  });

  it("can fetch the value from somewhere else, so the document does not have to hold it", async () => {
    t = await authForge({}, {
      collections: [collection({
        type: "crud", route: "events", model: "Event", schema: { title: { type: String } } as never,
        validations: {},
        routes: [{
          method: "post", path: "/", handler: "create", auth: "public", validation: false,
          actions: {
            after: [{
              emailAction: {
                from: "system-email-sender", to: "ops@example.com", type: "template", subject: "Count",
                template: {
                  name: "notification",
                  notification: {
                    userName: "there",
                    notificationTitle: async (ctx) => `${(await ctx.repositoryOf("Event").find({})).length} event(s) so far`,
                    notificationSummary: "s", notificationBody: "b", notificationUrl: "https://example.com", userEmail: "ops@example.com",
                  },
                },
              },
            }],
          },
        }],
      })],
    });
    await t.client.post("/events", { title: "One" });
    await t.client.post("/events", { title: "Two" });
    expect(t.email.sent.map((m) => m.html).filter((h) => h.includes("2 event(s) so far"))).toHaveLength(1);
    expect(t.email.sent.map((m) => m.html).filter((h) => h.includes("1 event(s) so far"))).toHaveLength(1);
  });
});
