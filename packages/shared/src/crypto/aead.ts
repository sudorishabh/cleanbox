import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { KeyRing } from "./keyring";

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface Sealed {
  keyVersion: number;
  iv: Buffer;
  /** Ciphertext with the 16-byte GCM auth tag appended. */
  ciphertext: Buffer;
}

/**
 * Encrypts with AES-256-GCM under the ring's active key.
 * `aad` binds the value to where it lives (a mailbox id, or "table:rowId:column"),
 * so a ciphertext copied anywhere else fails to decrypt.
 */
export function seal(ring: KeyRing, plaintext: string | Buffer, aad: string): Sealed {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, ring.key(ring.activeVersion), iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { keyVersion: ring.activeVersion, iv, ciphertext: Buffer.concat([body, cipher.getAuthTag()]) };
}

/** Decrypts a value from `seal`. Throws if the key, AAD or any byte is wrong. */
export function open(ring: KeyRing, sealed: Sealed, aad: string): Buffer {
  if (sealed.iv.length !== IV_BYTES || sealed.ciphertext.length < TAG_BYTES) {
    throw new Error("Malformed ciphertext");
  }
  const tagStart = sealed.ciphertext.length - TAG_BYTES;
  const decipher = createDecipheriv(ALGORITHM, ring.key(sealed.keyVersion), sealed.iv, {
    authTagLength: TAG_BYTES,
  });
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(sealed.ciphertext.subarray(tagStart));
  return Buffer.concat([decipher.update(sealed.ciphertext.subarray(0, tagStart)), decipher.final()]);
}
