import { open, seal, type Sealed } from "./aead";
import type { KeyRing } from "./keyring";

/** OAuth tokens for one mailbox. Stored only encrypted, never logged. */
export interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
}

/** Matches the mailboxes columns token_ciphertext, token_iv and token_key_version. */
export interface EncryptedTokens {
  ciphertext: Buffer;
  iv: Buffer;
  keyVersion: number;
}

const aad = (mailboxId: string) => `mailboxes:${mailboxId}:tokens`;

export function encryptTokens(ring: KeyRing, mailboxId: string, tokens: OAuthTokens): EncryptedTokens {
  const sealed = seal(ring, JSON.stringify(tokens), aad(mailboxId));
  return { ciphertext: sealed.ciphertext, iv: sealed.iv, keyVersion: sealed.keyVersion };
}

export function decryptTokens(ring: KeyRing, mailboxId: string, stored: EncryptedTokens): OAuthTokens {
  const sealed: Sealed = { keyVersion: stored.keyVersion, iv: stored.iv, ciphertext: stored.ciphertext };
  const parsed = JSON.parse(open(ring, sealed, aad(mailboxId)).toString("utf8")) as Partial<OAuthTokens>;
  if (typeof parsed.accessToken !== "string" || typeof parsed.refreshToken !== "string") {
    throw new Error("Decrypted tokens have the wrong shape");
  }
  return { accessToken: parsed.accessToken, refreshToken: parsed.refreshToken };
}
