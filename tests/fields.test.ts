import { describe, expect, it } from "vitest";
import { fields, mongooseFields, zodFields } from "../src/index.js";

const parse = (field: { zod: { safeParse: (value: unknown) => { success: boolean; data?: unknown; error?: { issues: Array<{ message: string }> } } } }, value: unknown) => {
  const result = field.zod.safeParse(value);
  return result.success ? { ok: true as const, data: result.data } : { ok: false as const, message: result.error?.issues[0]?.message };
};

describe("string helpers", () => {
  it("requires text and trims it", () => {
    expect(parse(fields.requiredString, "  hi  ")).toEqual({ ok: true, data: "hi" });
    expect(parse(fields.requiredString, "   ")).toEqual({ ok: false, message: "At least 1 character is required" });
    expect(parse(fields.requiredString, undefined).ok).toBe(false);
    expect(parse(fields.requiredString, 5).ok).toBe(false);
  });

  it("leaves an optional string out or fills an empty one", () => {
    expect(parse(fields.optionalString, undefined)).toEqual({ ok: true, data: undefined });
    expect(parse(fields.optionalEmptyString, undefined)).toEqual({ ok: true, data: "" });
    expect(parse(fields.optionalEmptyIndexString, undefined)).toEqual({ ok: true, data: "" });
  });

  it("normalises e-mail addresses", () => {
    expect(parse(fields.email, " Ada@Example.com ")).toEqual({ ok: true, data: "ada@example.com" });
    expect(parse(fields.email, "ada@localhost")).toEqual({ ok: false, message: "Invalid email address" });
  });

  it("limits the length of a password and never trims it", () => {
    expect(parse(fields.password, "short").ok).toBe(false);
    expect(parse(fields.password, "x".repeat(128)).ok).toBe(true);
    expect(parse(fields.password, "x".repeat(129)).ok).toBe(false);
    expect(parse(fields.password, " spaced out ")).toEqual({ ok: true, data: " spaced out " });
  });
});

describe("number helpers", () => {
  it("converts text and refuses anything below 0.1 for the required ones", () => {
    expect(parse(fields.requiredNumber, "12.5")).toEqual({ ok: true, data: 12.5 });
    expect(parse(fields.requiredNumber, 0.1)).toEqual({ ok: true, data: 0.1 });
    expect(parse(fields.requiredNumber, 0)).toEqual({ ok: false, message: "Number must be 0.1 or greater" });
    expect(parse(fields.requiredIndexNumber, 0).ok).toBe(false);
    expect(parse(fields.requiredNumber, "abc").ok).toBe(false);
  });

  it("defaults the optional ones to zero", () => {
    expect(parse(fields.optionalNumber, undefined)).toEqual({ ok: true, data: 0 });
    expect(parse(fields.optionalIndexNumber, "7")).toEqual({ ok: true, data: 7 });
  });
});

describe("boolean helpers", () => {
  it("accept real booleans only", () => {
    expect(parse(fields.boolean, true)).toEqual({ ok: true, data: true });
    expect(parse(fields.boolean, "true").ok).toBe(false);
    expect(parse(fields.boolean, undefined).ok).toBe(false);
  });

  it("fill their default", () => {
    expect(parse(fields.booleanTrue, undefined)).toEqual({ ok: true, data: true });
    expect(parse(fields.booleanFalse, undefined)).toEqual({ ok: true, data: false });
  });
});

describe("array helpers", () => {
  it("read a string array from JSON, from comma separated text or from a real array", () => {
    expect(parse(fields.stringArray, '["x","y"]')).toEqual({ ok: true, data: ["x", "y"] });
    expect(parse(fields.stringArray, "a, b")).toEqual({ ok: true, data: ["a", "b"] });
    expect(parse(fields.stringArray, ["a", " b "])).toEqual({ ok: true, data: ["a", " b "] });
    expect(parse(fields.stringArray, undefined)).toEqual({ ok: true, data: [] });
    expect(parse(fields.stringArray, ["a", 1]).ok).toBe(false);
  });

  it("require at least one item for a required string array", () => {
    expect(parse(fields.requiredStringArray, [])).toEqual({ ok: false, message: "Array must have at least 1 element" });
    expect(parse(fields.requiredStringArray, undefined).ok).toBe(false);
    expect(parse(fields.requiredStringArray, "a,b")).toEqual({ ok: true, data: ["a", "b"] });
  });

  it("keep the keys of every item of an object array", () => {
    expect(parse(fields.objectArray, [{ a: 1 }, { b: "two", nested: { c: true } }])).toEqual({
      ok: true,
      data: [{ a: 1 }, { b: "two", nested: { c: true } }],
    });
    expect(parse(fields.objectArray, '[{"a":1}]')).toEqual({ ok: true, data: [{ a: 1 }] });
    expect(parse({ zod: zodFields.objectArray }, [{ a: 1 }])).toEqual({ ok: true, data: [{ a: 1 }] });
  });

  it("default an object array to an empty list and refuse items that are not objects", () => {
    expect(parse(fields.objectArray, undefined)).toEqual({ ok: true, data: [] });
    expect(parse(fields.objectArray, null)).toEqual({ ok: true, data: [] });
    expect(parse(fields.objectArray, "not json")).toEqual({ ok: true, data: [] });
    expect(parse(fields.objectArray, [1]).ok).toBe(false);
    expect((fields.objectArray.mongoose as { default: () => unknown[] }).default()).toEqual([]);
    expect((mongooseFields.objectArray as { default: () => unknown[] }).default()).toEqual([]);
  });
});

describe("reference helpers", () => {
  it("accept 24 hexadecimal characters only", () => {
    const id = "665f1c2e8b3a4d0012a10001";
    for (const helper of [fields.objectId, fields.requiredObjectId, fields.userRef, fields.requiredUserRef]) {
      expect(parse(helper, id)).toEqual({ ok: true, data: id });
      expect(parse(helper, "nope")).toEqual({ ok: false, message: "Invalid ObjectId" });
    }
  });

  it("point the user references at the User model", () => {
    expect((fields.userRef.mongoose as { ref: string }).ref).toBe("User");
    expect((fields.requiredUserRef.mongoose as { required: boolean }).required).toBe(true);
  });

  it("check every id of a reference array", () => {
    expect(parse(fields.userRefArray, undefined)).toEqual({ ok: true, data: [] });
    expect(parse(fields.userRefArray, [])).toEqual({ ok: true, data: [] });
    expect(parse(fields.userRefArray, ["nope"])).toEqual({ ok: false, message: "Invalid ObjectId" });
  });
});

describe("date helpers", () => {
  it("convert date text to a date", () => {
    expect(parse(fields.requiredDate, "2026-01-15T10:30:00.000Z")).toEqual({ ok: true, data: new Date("2026-01-15T10:30:00.000Z") });
    expect(parse(fields.requiredDate, "soon").ok).toBe(false);
    expect(parse(fields.requiredDate, undefined).ok).toBe(false);
    expect(parse(fields.optionalDate, undefined)).toEqual({ ok: true, data: undefined });
  });

  it("fill the current time for dateNow", () => {
    const result = parse(fields.dateNow, undefined);
    expect(result.ok && result.data instanceof Date).toBe(true);
  });

  it("declare both timestamps", () => {
    expect(Object.keys(fields.timestamps)).toEqual(["createdAt", "updatedAt"]);
  });
});

describe("enum helpers", () => {
  it("accept the ten roles and default to user", () => {
    expect(parse(fields.role, undefined)).toEqual({ ok: true, data: "user" });
    expect(parse(fields.role, "super_admin")).toEqual({ ok: true, data: "super_admin" });
    expect(parse(fields.role, "boss").ok).toBe(false);
  });

  it("accept the fifteen provider names and default to local", () => {
    expect(parse(fields.provider, undefined)).toEqual({ ok: true, data: "local" });
    expect(parse(fields.provider, "github")).toEqual({ ok: true, data: "github" });
    expect(parse(fields.provider, "keycloak").ok).toBe(false);
    expect((fields.provider.mongoose as { enum: string[] }).enum).toHaveLength(15);
  });

  it("know the one-time code purposes and states", () => {
    expect(parse(fields.purposeOTP, "password_reset")).toEqual({ ok: true, data: "password_reset" });
    expect(parse(fields.purposeOTP, undefined).ok).toBe(false);
    expect(parse(fields.otpStatus, undefined)).toEqual({ ok: true, data: "pending" });
    expect(parse(fields.otp, "123").ok).toBe(false);
    expect(parse(fields.otp, "1234").ok).toBe(true);
    expect(parse(fields.otpCount, 11).ok).toBe(false);
  });
});

describe("file and encryption helpers", () => {
  it("require a storage key and a valid address for required file metadata", () => {
    const file = { storageKey: "k", url: "https://cdn.example.com/a.png", bytes: 10 };
    expect(parse(fields.requiredFileMetaData, [file])).toEqual({ ok: true, data: [file] });
    expect(parse(fields.requiredFileMetaData, [{ storageKey: "k", url: "not a url" }]).ok).toBe(false);
    expect(parse(fields.requiredFileMetaData, [{ url: file.url }]).ok).toBe(false);
  });

  it("let optional file metadata be missing and fill empty strings for the empty variant", () => {
    expect(parse(fields.optionalFileMetaData, undefined)).toEqual({ ok: true, data: undefined });
    expect(parse(fields.optionalEmptyFileMetaData, [{}])).toEqual({ ok: true, data: [{ storageKey: "", url: "" }] });
  });

  it("describe an encrypted value with four text parts", () => {
    const sealed = { str: "a", nonce: "b", publicKey: "c", securedPrivateKey: "d" };
    expect(parse(fields.encryptedString, sealed)).toEqual({ ok: true, data: sealed });
    expect(parse(fields.encryptedString, { str: "a" }).ok).toBe(false);
  });
});

describe("the halves", () => {
  it("export a Mongoose half and a Zod half for every helper except timestamps", () => {
    for (const [name, field] of Object.entries(fields)) {
      if (name === "timestamps") continue;
      expect(field, name).toHaveProperty("mongoose");
      expect(field, name).toHaveProperty("zod");
    }
  });
});
