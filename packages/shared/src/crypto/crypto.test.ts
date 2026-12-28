import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  decryptField,
  decryptTokens,
  encryptField,
  encryptTokens,
  fieldAad,
  parseKeyRing,
  safeEqual,
} from "./index";

const k = () => randomBytes(32).toString("base64");

describe("parseKeyRing", () => {
  it("rejects keys that are not 32 bytes", () => {
    expect(() => parseKeyRing(`1:${randomBytes(16).toString("base64")}`, 1)).toThrow(/32 bytes/);
  });
  it("rejects an active version that is not listed", () => {
    expect(() => parseKeyRing(`1:${k()}`, 2)).toThrow(/active version 2/);
  });
  it("rejects duplicate versions and malformed entries", () => {
    expect(() => parseKeyRing(`1:${k()},1:${k()}`, 1)).toThrow(/twice/);
    expect(() => parseKeyRing(k(), 1)).toThrow(/version:base64key/);
  });
  it("does not put key material in its error messages", () => {
    const bad = randomBytes(16).toString("base64");
    try {
      parseKeyRing(`1:${bad}`, 1);
    } catch (e) {
      expect(String(e)).not.toContain(bad);
    }
  });
});

describe("field encryption", () => {
  const ring = parseKeyRing(`1:${k()}`, 1);
  const aad = fieldAad("threads", "row-1", "subject_enc");

  it("round-trips and uses a fresh IV every time", () => {
    const a = encryptField(ring, "Q3 board pack — final review", aad);
    const b = encryptField(ring, "Q3 board pack — final review", aad);
    expect(a.value.equals(b.value)).toBe(false);
    expect(decryptField(ring, a, aad)).toBe("Q3 board pack — final review");
  });

  it("does not leave the plaintext visible in the stored bytes", () => {
    const field = encryptField(ring, "Confidential acquisition", aad);
    expect(field.value.toString("utf8")).not.toContain("Confidential");
  });

  it("fails when the value is moved to another row or column", () => {
    const field = encryptField(ring, "hello", aad);
    expect(() => decryptField(ring, field, fieldAad("threads", "row-2", "subject_enc"))).toThrow();
    expect(() => decryptField(ring, field, fieldAad("threads", "row-1", "preview_enc"))).toThrow();
  });

  it("fails when any byte is tampered with", () => {
    const field = encryptField(ring, "hello", aad);
    field.value[field.value.length - 1]! ^= 1;
    expect(() => decryptField(ring, field, aad)).toThrow();
  });

  it("still decrypts old rows after the active key rotates", () => {
    const v1 = k();
    const old = encryptField(parseKeyRing(`1:${v1}`, 1), "before rotation", aad);
    const rotated = parseKeyRing(`1:${v1},2:${k()}`, 2);
    expect(decryptField(rotated, old, aad)).toBe("before rotation");
    expect(encryptField(rotated, "after", aad).keyVersion).toBe(2);
  });
});

describe("token encryption", () => {
  const ring = parseKeyRing(`1:${k()}`, 1);
  const tokens = { accessToken: "ya29.access", refreshToken: "1//refresh" };

  it("round-trips for the same mailbox", () => {
    const stored = encryptTokens(ring, "mailbox-a", tokens);
    expect(decryptTokens(ring, "mailbox-a", stored)).toEqual(tokens);
  });

  it("fails when the ciphertext is copied onto another mailbox", () => {
    const stored = encryptTokens(ring, "mailbox-a", tokens);
    expect(() => decryptTokens(ring, "mailbox-b", stored)).toThrow();
  });

  it("fails with a different key", () => {
    const stored = encryptTokens(ring, "mailbox-a", tokens);
    expect(() => decryptTokens(parseKeyRing(`1:${k()}`, 1), "mailbox-a", stored)).toThrow();
  });
});

describe("safeEqual", () => {
  it("compares by value and handles different lengths", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});
