import { schema, type Database } from "@clearbox/db";
import { ProviderError, type MailProvider, type ProviderContext, type TokenSet } from "@clearbox/providers";
import { decryptTokens, encryptTokens, type KeyRing } from "@clearbox/shared/crypto";
import { eq } from "drizzle-orm";

export type MailboxRow = typeof schema.mailboxes.$inferSelect;

/** Refresh this long before expiry, so a token never runs out mid-request. */
const REFRESH_EARLY_MS = 2 * 60 * 1000;

export const DISCONNECTED_MESSAGE = "Clearbox lost access to this account. Reconnect it to keep it in sync.";

/** The mailbox columns that hold a token set, encrypted with the mailbox id as AAD. */
export function tokenColumns(tokenKeys: KeyRing, mailboxId: string, tokens: TokenSet) {
  const sealed = encryptTokens(tokenKeys, mailboxId, { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken });
  return {
    tokenCiphertext: sealed.ciphertext,
    tokenIv: sealed.iv,
    tokenKeyVersion: sealed.keyVersion,
    tokenExpiresAt: tokens.expiresAt,
    grantedScopes: tokens.scopes,
  };
}

export function decryptMailboxTokens(tokenKeys: KeyRing, mailbox: MailboxRow) {
  return decryptTokens(tokenKeys, mailbox.id, {
    ciphertext: mailbox.tokenCiphertext,
    iv: mailbox.tokenIv,
    keyVersion: mailbox.tokenKeyVersion,
  });
}

export async function markDisconnected(db: Database, mailboxId: string) {
  await db
    .update(schema.mailboxes)
    .set({ syncState: "disconnected", syncError: DISCONNECTED_MESSAGE, syncProgress: null })
    .where(eq(schema.mailboxes.id, mailboxId));
}

/**
 * A provider context for one mailbox. Tokens are decrypted only in memory, refreshed
 * shortly before they expire, and written back encrypted. A refresh the provider refuses
 * (the user revoked access) marks the mailbox disconnected, so the Reconnect banner shows.
 */
export function mailboxContext(
  deps: { db: Database; tokenKeys: KeyRing; provider: MailProvider },
  mailbox: MailboxRow,
  signal?: AbortSignal,
): ProviderContext {
  let current = { ...decryptMailboxTokens(deps.tokenKeys, mailbox), expiresAt: mailbox.tokenExpiresAt };
  let refreshing: Promise<string> | null = null;

  return {
    mailboxId: mailbox.id,
    signal,
    getAccessToken() {
      if (current.expiresAt.getTime() - Date.now() > REFRESH_EARLY_MS) return Promise.resolve(current.accessToken);
      refreshing ??= (async () => {
        try {
          const next = await deps.provider.refresh(current.refreshToken);
          await deps.db
            .update(schema.mailboxes)
            .set(tokenColumns(deps.tokenKeys, mailbox.id, next))
            .where(eq(schema.mailboxes.id, mailbox.id));
          current = { accessToken: next.accessToken, refreshToken: next.refreshToken, expiresAt: next.expiresAt };
          return next.accessToken;
        } catch (error) {
          if (error instanceof ProviderError && error.code === "auth-revoked") await markDisconnected(deps.db, mailbox.id);
          throw error;
        } finally {
          refreshing = null;
        }
      })();
      return refreshing;
    },
  };
}
