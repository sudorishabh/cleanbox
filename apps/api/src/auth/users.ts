import { schema, type Database } from "@clearbox/db";
import { hmacSha256 } from "@clearbox/shared/crypto";
import { and, eq } from "drizzle-orm";
import type { OidcIdentity } from "./oidc";

export class AccountConflictError extends Error {
  constructor(readonly existingMethods: string[]) {
    super("email_in_use");
    this.name = "AccountConflictError";
  }
}

/** The audit log refers to users by HMAC, so rows outlive the account without identifying it. */
export const auditUserRef = (auditKey: string, userId: string) => hmacSha256(auditKey, userId);

/**
 * Finds the user for a verified sign-in, or creates one.
 * An existing account with the same email is linked only when the provider verified the
 * address (Google). Otherwise the sign-in is refused, so nobody can take over an account
 * by setting someone else's email on a directory profile.
 */
export async function findOrCreateUser(
  db: Database,
  identity: OidcIdentity,
  auditKey: string,
  requestId?: string,
): Promise<{ userId: string; created: boolean }> {
  return db.transaction(async (tx) => {
    const [known] = await tx
      .select({ userId: schema.authIdentities.userId })
      .from(schema.authIdentities)
      .where(
        and(eq(schema.authIdentities.method, identity.method), eq(schema.authIdentities.subject, identity.subject)),
      );
    if (known) return { userId: known.userId, created: false };

    const [existing] = await tx.select().from(schema.users).where(eq(schema.users.email, identity.email));
    if (existing) {
      if (!identity.emailVerified) {
        const methods = await tx
          .select({ method: schema.authIdentities.method })
          .from(schema.authIdentities)
          .where(eq(schema.authIdentities.userId, existing.id));
        throw new AccountConflictError(methods.map((m) => m.method));
      }
      await tx.insert(schema.authIdentities).values({
        userId: existing.id,
        method: identity.method,
        subject: identity.subject,
        email: identity.email,
        emailVerified: identity.emailVerified,
      });
      return { userId: existing.id, created: false };
    }

    const [user] = await tx.insert(schema.users).values({ email: identity.email, emailVerified: identity.emailVerified, name: identity.name }).returning();
    await tx.insert(schema.authIdentities).values({
      userId: user!.id,
      method: identity.method,
      subject: identity.subject,
      email: identity.email,
      emailVerified: identity.emailVerified,
    });
    await tx.insert(schema.auditLog).values({
      userRef: auditUserRef(auditKey, user!.id),
      action: "user.signup",
      requestId,
    });
    return { userId: user!.id, created: true };
  });
}
