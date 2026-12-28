import { schema, type Database } from "@clearbox/db";
import { hmacSha256 } from "@clearbox/shared/crypto";
import { and, eq } from "drizzle-orm";
import type { OidcIdentity } from "./oidc";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

export class AccountConflictError extends Error {
  constructor() {
    super("email_in_use");
    this.name = "AccountConflictError";
  }
}

/** The audit log refers to users by HMAC, so rows outlive the account without identifying it. */
export const auditUserRef = (auditKey: string, userId: string) => hmacSha256(auditKey, userId);

const identityValues = (userId: string, identity: OidcIdentity) => ({
  userId,
  method: identity.method,
  subject: identity.subject,
  email: identity.email,
  emailVerified: identity.emailVerified,
});

/** Finds an identity by provider and provider user id. Email never identifies anyone. */
export async function findIdentity(db: Database | Tx, identity: Pick<OidcIdentity, "method" | "subject">) {
  const [row] = await db
    .select()
    .from(schema.authIdentities)
    .where(
      and(eq(schema.authIdentities.method, identity.method), eq(schema.authIdentities.subject, identity.subject)),
    );
  return row;
}

/**
 * Finds the user for a sign-in, or creates one.
 *
 * - A known identity (provider + provider user id) signs in to its account. Its email and
 *   verification are refreshed, but never move it to another account.
 * - A new identity joins an existing account only when both sides are verified: the provider
 *   vouches for the incoming address and the account's address came from a verified identity.
 * - A verified identity with no verified owner gets its own account, even if an unverified
 *   account shows the same address. Whoever set that address can't capture the real owner.
 * - An unverified identity never joins. If the address is already in use it is refused, and
 *   the person links it from Settings after signing in the usual way.
 */
export async function findOrCreateUser(
  db: Database,
  identity: OidcIdentity,
  auditKey: string,
  requestId?: string,
): Promise<{ userId: string; created: boolean }> {
  return db.transaction(async (tx) => {
    const known = await findIdentity(tx, identity);
    if (known) {
      await tx
        .update(schema.authIdentities)
        .set({ email: identity.email, emailVerified: identity.emailVerified })
        .where(eq(schema.authIdentities.id, known.id));
      return { userId: known.userId, created: false };
    }

    const sameEmail = await tx
      .select({ id: schema.users.id, emailVerified: schema.users.emailVerified })
      .from(schema.users)
      .where(eq(schema.users.email, identity.email));

    if (identity.emailVerified) {
      const owner = sameEmail.find((u) => u.emailVerified);
      if (owner) {
        // A second account at the same provider (a recycled address) is not the same person.
        const [sameProvider] = await tx
          .select({ id: schema.authIdentities.id })
          .from(schema.authIdentities)
          .where(and(eq(schema.authIdentities.userId, owner.id), eq(schema.authIdentities.method, identity.method)));
        if (sameProvider) throw new AccountConflictError();
        await tx.insert(schema.authIdentities).values(identityValues(owner.id, identity));
        await tx.insert(schema.auditLog).values({
          userRef: auditUserRef(auditKey, owner.id),
          action: "identity.link",
          requestId,
        });
        return { userId: owner.id, created: false };
      }
    } else if (sameEmail.length > 0) {
      throw new AccountConflictError();
    }

    const [user] = await tx
      .insert(schema.users)
      .values({ email: identity.email, emailVerified: identity.emailVerified, name: identity.name })
      .returning({ id: schema.users.id });
    await tx.insert(schema.authIdentities).values(identityValues(user!.id, identity));
    await tx.insert(schema.auditLog).values({
      userRef: auditUserRef(auditKey, user!.id),
      action: "user.signup",
      requestId,
    });
    return { userId: user!.id, created: true };
  });
}
