import { open, seal } from "./aead";
import type { KeyRing } from "./keyring";

/** Encrypted subject or preview: IV ‖ ciphertext ‖ tag in one bytea, plus the key version column. */
export interface EncryptedField {
  value: Buffer;
  keyVersion: number;
}

/** The AAD for a content field. A value moved to another row or column fails to decrypt. */
export function fieldAad(table: string, rowId: string, column: string): string {
  return `${table}:${rowId}:${column}`;
}

export function encryptField(ring: KeyRing, plaintext: string, aad: string): EncryptedField {
  const sealed = seal(ring, plaintext, aad);
  return { value: Buffer.concat([sealed.iv, sealed.ciphertext]), keyVersion: sealed.keyVersion };
}

export function decryptField(ring: KeyRing, field: EncryptedField, aad: string): string {
  const iv = field.value.subarray(0, 12);
  const ciphertext = field.value.subarray(12);
  return open(ring, { keyVersion: field.keyVersion, iv, ciphertext }, aad).toString("utf8");
}
