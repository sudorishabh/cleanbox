import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "./client";
import * as s from "./schema/index";
import { resetTestDatabase } from "./testing";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("schema (integration)", () => {
  let handle: ReturnType<typeof createDb>;
  const db = () => handle.db;

  beforeAll(async () => {
    await resetTestDatabase(url!);
    handle = createDb(url!, { max: 2 });
  });
  afterAll(() => handle?.close());
  beforeEach(async () => {
    await db().delete(s.users);
  });

  const enc = Buffer.from("ciphertext");

  async function seed() {
    const [user] = await db().insert(s.users).values({ email: "Alex@Example.com", emailVerified: true }).returning();
    const [mailbox] = await db()
      .insert(s.mailboxes)
      .values({
        userId: user!.id,
        provider: "gmail",
        providerAccountId: "sub-1",
        email: "alex@example.com",
        displayName: "Work",
        color: "blue",
        syncState: "synced",
        grantedScopes: ["openid"],
        tokenCiphertext: enc,
        tokenIv: enc,
        tokenKeyVersion: 1,
        tokenExpiresAt: new Date(),
      })
      .returning();
    const [thread] = await db()
      .insert(s.threads)
      .values({
        userId: user!.id,
        mailboxId: mailbox!.id,
        providerThreadId: "t-1",
        subjectEnc: enc,
        previewEnc: enc,
        contentKeyVersion: 1,
        participants: [],
        lastMessageAt: new Date(),
        lastMessageFromMe: false,
        messageCount: 1,
        unread: true,
        starred: false,
        hasAttachments: false,
        inInbox: true,
      })
      .returning();
    const [message] = await db()
      .insert(s.messages)
      .values({
        userId: user!.id,
        threadId: thread!.id,
        providerMessageId: "m-1",
        subjectEnc: enc,
        previewEnc: enc,
        contentKeyVersion: 1,
        fromEmail: "client@acme.com",
        toRecipients: [],
        sentAt: new Date(),
        isFromMe: false,
      })
      .returning();
    return { user: user!, mailbox: mailbox!, thread: thread!, message: message! };
  }

  it("lets only one account own a verified address, compared case-insensitively", async () => {
    await seed();
    await expect(db().insert(s.users).values({ email: "alex@example.COM", emailVerified: true })).rejects.toThrow();
  });

  it("lets an unverified account share an address without reserving it", async () => {
    await db().insert(s.users).values({ email: "alex@example.com" });
    await db().insert(s.users).values({ email: "alex@example.com" });
    await expect(db().insert(s.users).values({ email: "alex@example.com", emailVerified: true })).resolves.toBeDefined();
  });

  it("allows one identity per provider on an account", async () => {
    const { user } = await seed();
    const identity = { userId: user.id, method: "google" as const, email: "alex@example.com", emailVerified: true };
    await db().insert(s.authIdentities).values({ ...identity, subject: "sub-1" });
    await expect(db().insert(s.authIdentities).values({ ...identity, subject: "sub-2" })).rejects.toThrow();
  });

  it("generates time-ordered uuid v7 ids", async () => {
    const { user } = await seed();
    expect(user.id[14]).toBe("7");
  });

  it("keeps a correction without its message, then deletes it with the mailbox", async () => {
    const { user, mailbox, message } = await seed();
    const [feedback] = await db()
      .insert(s.aiFeedback)
      .values({
        userId: user.id,
        mailboxId: mailbox.id,
        messageId: message.id,
        senderDomain: "acme.com",
        field: "type",
        fromValue: "newsletter",
        toValue: "client",
      })
      .returning();

    await db().delete(s.messages).where(eq(s.messages.id, message.id));
    const [kept] = await db().select().from(s.aiFeedback).where(eq(s.aiFeedback.id, feedback!.id));
    expect(kept?.messageId).toBeNull();
    expect(kept?.senderDomain).toBe("acme.com");

    await db().delete(s.mailboxes).where(eq(s.mailboxes.id, mailbox.id));
    expect(await db().select().from(s.aiFeedback)).toHaveLength(0);
  });

  it("deletes threads, messages and scheduled sends when a mailbox is disconnected", async () => {
    const { user, mailbox, thread } = await seed();
    await db().insert(s.scheduledSends).values({
      userId: user.id,
      mailboxId: mailbox.id,
      providerDraftId: "r-1",
      sendAt: new Date(),
      threadId: thread.id,
      state: "scheduled",
    });

    await db().delete(s.mailboxes).where(eq(s.mailboxes.id, mailbox.id));
    expect(await db().select().from(s.threads)).toHaveLength(0);
    expect(await db().select().from(s.messages)).toHaveLength(0);
    expect(await db().select().from(s.scheduledSends)).toHaveLength(0);
  });

  it("deletes everything a user owns, but keeps the content-free audit log", async () => {
    const { user } = await seed();
    await db().insert(s.auditLog).values({ userRef: Buffer.from("hmac"), action: "user.signup" });
    await db().delete(s.users).where(eq(s.users.id, user.id));
    expect(await db().select().from(s.mailboxes)).toHaveLength(0);
    expect(await db().select().from(s.threads)).toHaveLength(0);
    expect(await db().select().from(s.auditLog)).toHaveLength(1);
  });

  it("rejects sign-in methods other than Google and Microsoft", async () => {
    const { user } = await seed();
    await expect(
      db()
        .insert(s.authIdentities)
        // @ts-expect-error — checks the database constraint, not just the type
        .values({ userId: user.id, method: "magic_link", subject: "x", email: "a@b.c", emailVerified: false }),
    ).rejects.toThrow();
  });
});
