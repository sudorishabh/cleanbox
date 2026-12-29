import type { Database } from "@clearbox/db";
import { decryptMailboxTokens, mailboxContext, pushProviders, type MailboxRow } from "@clearbox/mail";
import { ProviderError } from "@clearbox/providers";
import type { KeyRing } from "@clearbox/shared/crypto";
import type { FastifyBaseLogger } from "fastify";
import { pushSettings, type Config } from "../config";
import type { MailProviders } from "./providers";

/**
 * Ends Clearbox's access to a mailbox before its data is deleted: stops push, then revokes
 * the grant at the provider. Best effort: a grant may already be revoked, and the delete goes
 * ahead either way. Logs error codes only.
 */
export async function revokeMailbox(
  deps: { db: Database; tokenKeys: KeyRing; config: Pick<Config, "gmailPush" | "graphPush">; providers: MailProviders; log: FastifyBaseLogger },
  mailbox: MailboxRow,
) {
  const provider = deps.providers[mailbox.provider];
  if (!provider) return;
  const code = (error: unknown) => (error instanceof ProviderError ? error.code : "unknown");
  if (pushProviders(pushSettings(deps.config)).includes(mailbox.provider) && mailbox.syncState !== "disconnected") {
    try {
      await provider.stopWatch(mailboxContext({ db: deps.db, tokenKeys: deps.tokenKeys, provider }, mailbox), mailbox.watchId ?? undefined);
    } catch (error) {
      deps.log.warn({ code: code(error), provider: mailbox.provider }, "watch stop failed");
    }
  }
  try {
    await provider.revoke(decryptMailboxTokens(deps.tokenKeys, mailbox).refreshToken);
  } catch (error) {
    deps.log.warn({ code: code(error), provider: mailbox.provider }, "token revoke failed");
  }
}
