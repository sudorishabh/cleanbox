import { createDb, schema } from "@clearbox/db";
import { resetTestDatabase } from "@clearbox/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { purgeExpiredSessions } from "./purge-sessions";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("purgeExpiredSessions (integration)", () => {
  let handle: ReturnType<typeof createDb>;
  beforeAll(async () => {
    await resetTestDatabase(url!);
    handle = createDb(url!, { max: 2 });
  });
  afterAll(() => handle?.close());

  it("removes only expired sessions", async () => {
    const { db } = handle;
    const [user] = await db.insert(schema.users).values({ email: "a@example.com" }).returning();
    const now = new Date("2026-06-01T00:00:00Z");
    const session = (id: string, expiresAt: Date) => ({
      idHash: Buffer.from(id),
      userId: user!.id,
      csrfSecret: Buffer.from("x"),
      expiresAt,
    });
    await db.insert(schema.sessions).values([
      session("expired", new Date(now.getTime() - 1000)),
      session("active", new Date(now.getTime() + 1000)),
    ]);

    expect(await purgeExpiredSessions(db, now)).toBe(1);
    const left = await db.select().from(schema.sessions);
    expect(left.map((s) => s.idHash.toString())).toEqual(["active"]);
  });
});
