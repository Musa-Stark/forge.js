import { afterEach, describe, expect, it } from "vitest";
import { collection } from "../src/index.js";
import { ForgeConfig } from "../src/config/ForgeConfig.js";
import { ConfigurationError } from "../src/errors/index.js";
import { TemplateRenderer } from "../src/email/TemplateRenderer.js";
import { createTestForge, testAuthConfig, type TestForge } from "../src/testing/index.js";
import { PASSWORD } from "./helpers.js";

const renderer = new TemplateRenderer();
const names = renderer.names();
const common = {
  companyName: "Forge", companyUrl: "https://forge.test", companyAddress: "1 St", supportEmail: "h@forge.test",
  unsubscribeUrl: "https://forge.test/u", currentYear: 2026, userName: "Ada", otpCode: "123456",
};
const LOGO = "https://cdn.forge.test/logo.png";
const company = { companyName: "Forge", companyUrl: "https://forge.test", companyAddress: "1 Test St", supportEmail: "help@forge.test", unsubscribeUrl: "https://forge.test/unsub" };

let t: TestForge;
afterEach(() => t?.close());

describe("the icon at the top of an e-mail", () => {
  it.each(names)("'%s' draws no inline SVG, which Gmail and Outlook do not show", async (name) => {
    for (const logoUrl of [undefined, LOGO]) {
      const html = await renderer.render(name, { ...common, ...(logoUrl ? { logoUrl } : {}) });
      expect(html).not.toMatch(/<svg/i);
    }
  });

  it.each(names)("'%s' shows its icon as text on a tile, and draws no image", async (name) => {
    const html = await renderer.render(name, common);
    expect(html).toMatch(/<td width="56" height="56" align="center" valign="middle" bgcolor="#[0-9A-F]{6}" style="[^"]*font-size:26px[^"]*">(&#x[0-9A-F]+;)+|@<\/td>/);
    expect(html).not.toMatch(/<img/i);
  });

  it("gives every kind of e-mail an icon, and the icons are written as character references", async () => {
    const tiles = new Set<string>();
    for (const name of names) {
      const html = await renderer.render(name, common);
      const tile = /font-size:26px[^>]*>((?:&#x[0-9A-F]+;)+|@)<\/td>/.exec(html);
      expect(tile, name).not.toBeNull();
      tiles.add(tile![1]!);
    }
    // 25 icons are shared by 45 templates, so most templates share theirs with a neighbour of the same meaning.
    expect(tiles.size).toBe(25);
  });

  it("marks a notice with the same kind of icon", async () => {
    const html = await renderer.render("security-alert", common);
    expect(html).toContain('<span style="font-family:\'Apple Color Emoji\'');
    expect(html).toContain("&#x26A0;&#xFE0F;");
  });
});

describe("a logo of your own", () => {
  it.each(names)("replaces the icon of '%s' with the picture", async (name) => {
    const html = await renderer.render(name, { ...common, logoUrl: LOGO });
    expect(html.match(/<img/gi)).toHaveLength(1);
    expect(html).toContain(`<img src="${LOGO}" alt="Forge" height="44"`);
    expect(html).not.toContain('width="56" height="56"');
  });

  it("falls back to the company name as the alt text, escaped", async () => {
    const html = await renderer.render("welcome", { ...common, companyName: 'A "B" <i>', logoUrl: LOGO });
    expect(html).toContain('alt="A &quot;B&quot; &lt;i&gt;"');
  });

  it.each([
    ['https://cdn.forge.test/a.png" onerror="alert(1)', 'a.png&quot; onerror=&quot;alert(1)"'],
    ["https://cdn.forge.test/a.png'><script>alert(1)</script>", "a.png&#39;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"],
  ])("cannot break out of the address (%s)", async (logoUrl, escaped) => {
    const html = await renderer.render("welcome", { ...common, logoUrl });
    expect(html).not.toContain('" onerror="');
    expect(html).not.toContain("<script>alert(1)");
    expect(html).toContain(`<img src="https://cdn.forge.test/${escaped}`);
  });

  it.each(["javascript:alert(1)", "data:image/png;base64,AAAA", "ftp://cdn.forge.test/logo.png", "not a url", ""])(
    "draws the icon and no image for the unsafe address %j",
    async (logoUrl) => {
      const html = await renderer.render("welcome", { ...common, logoUrl });
      expect(html).not.toMatch(/<img/i);
      expect(html).toContain('width="56" height="56"');
      expect(html).not.toMatch(/javascript:|data:image/i);
    },
  );

  it("is used by the e-mails that the built-in sign-in sends", async () => {
    t = await createTestForge({
      builtinConfig: { auth: testAuthConfig({}), account: { mode: "builtin" }, email: { ...company, logoUrl: LOGO } },
    });
    const client = t.newClient();
    await client.post("/auth/signup", { name: "Ada", email: "ada@example.com", password: PASSWORD });
    await client.post("/auth/forgot-password", { email: "ada@example.com" });
    const html = t.email.lastTo("ada@example.com")?.html ?? "";
    expect(html).toContain(`<img src="${LOGO}" alt="Forge"`);
    expect(html).not.toMatch(/<svg/i);
  });

  it("can be set for one e-mail of an emailAction, and the others keep the logo of the app", async () => {
    const action = (logo: Record<string, string>) => ({
      emailAction: {
        from: "system-email-sender", to: "ops@example.com", type: "template" as const, subject: "Event",
        template: { name: "notification" as const, notification: { userName: "Ops", ...logo } as never },
      },
    });
    t = await createTestForge({
      builtinConfig: { auth: testAuthConfig({}), account: { mode: "builtin" }, email: { ...company, logoUrl: LOGO } },
      collections: [collection({
        type: "crud", route: "events", model: "Event", schema: { title: { type: String } } as never, validations: {},
        routes: [
          { method: "post", path: "/", handler: "create", auth: "public", validation: false, actions: { after: [action({})] } },
          { method: "post", path: "/other", handler: "create", auth: "public", validation: false, actions: { after: [action({ logoUrl: "https://cdn.forge.test/other.png" })] } },
        ],
      })],
    });
    await t.client.post("/events", {});
    expect(t.email.lastTo("ops@example.com")?.html).toContain(`<img src="${LOGO}"`);
    await t.client.post("/events/other", {});
    const html = t.email.lastTo("ops@example.com")?.html ?? "";
    expect(html).toContain('<img src="https://cdn.forge.test/other.png"');
    expect(html).not.toContain(LOGO);
  });
});

describe("the logoUrl option", () => {
  const configure = (logoUrl: unknown) => new ForgeConfig({ ENV: "test", builtinConfig: { email: { ...company, logoUrl } as never } });
  const problemsOf = (fn: () => unknown): string[] => {
    try {
      fn();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigurationError);
      return (error as ConfigurationError).details?.problems as string[];
    }
    return [];
  };
  const logoWarnings = (logoUrl: unknown) => configure(logoUrl).warnings.filter((w) => w.includes("logoUrl"));

  it("accepts an https picture without a warning, and an empty value as no logo", () => {
    expect(logoWarnings(LOGO)).toEqual([]);
    expect(logoWarnings("https://cdn.forge.test/logo.png?v=3")).toEqual([]);
    expect(logoWarnings("")).toEqual([]);
    expect(logoWarnings("   ")).toEqual([]);
    expect(new ForgeConfig({ ENV: "test", builtinConfig: { email: company } }).email).toEqual(company);
  });

  it.each(["not a url", "data:image/png;base64,AAAA", "javascript:alert(1)", "ftp://cdn.forge.test/logo.png", "//cdn.forge.test/logo.png", "/logo.png", 42])(
    "refuses %j at start-up",
    (logoUrl) => {
      const problems = problemsOf(() => configure(logoUrl));
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain("builtinConfig.email.logoUrl");
      expect(problems[0]).toContain("is not an http(s) address");
      expect(problems[0]).toContain("https://example.com/logo.png");
    },
  );

  it.each(["https://cdn.forge.test/logo.svg", "https://cdn.forge.test/logo.SVG?v=2"])("warns about the SVG picture %s", (logoUrl) => {
    const warnings = logoWarnings(logoUrl);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("SVG");
    expect(warnings[0]).toContain("PNG, JPEG or GIF");
  });

  it("warns about an address that uses http", () => {
    const warnings = logoWarnings("http://cdn.forge.test/logo.png");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("https");
  });
});
