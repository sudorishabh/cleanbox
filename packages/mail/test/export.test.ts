import { createDb, schema } from "@clearbox/db";
import { sealActionItem } from "@clearbox/db/sealed";
import { resetTestDatabase } from "@clearbox/db/testing";
import { parseKeyRing } from "@clearbox/shared/crypto";
import { Redis } from "ioredis";
import { randomBytes } from "node:crypto";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { exportKey, exportState, failExportJob, runExportJob, saveThread, startExport, takeExport, tokenColumns, type UserExport } from "../src";
import { ME, meta, NOW } from "./meta";

const url = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL ?? "redis://localhost:6379/15";
const ring = () => parseKeyRing(`1:${randomBytes(32).toString("base64")}`, 1);

describe.skipIf(!url)("data export (integration)", () => {
  let handle: ReturnType<typeof createDb>;
  let redis: Redis;
  const tokenKeys = ring();
  const contentKeys = ring();
  const mailboxId = "0194a0c0-0000-7000-8000-000000000001";
  let userId: string;
  const deps = () => ({ db: handle.db, redis, contentKeys });

  beforeAll(async () => {
    await resetTestDatabase(url!);
    handle = createDb(url!, { max: 3 });
    redis = new Redis(redisUrl);
  });
  afterAll(async () => {
    await Promise.allSettled([handle?.close(), redis?.quit()]);
  });
  beforeEach(async () => {
    await redis.flushdb();
    await handle.db.delete(schema.users);
    const [user] = await handle.db.insert(schema.users).values({ email: ME, emailVerified: true }).returning();
    userId = user!.id;
    await handle.db.insert(schema.mailboxes).values({
      id: mailboxId,
      userId,
      provider: "gmail",
      providerAccountId: "g-1",
      email: ME,
      displayName: "Alex",
      color: "#3b82f6",
      syncState: "synced",
      historyCursor: "history-1",
      ...tokenColumns(tokenKeys, mailboxId, { accessToken: "secret-access", refreshToken: "secret-refresh", expiresAt: new Date(Date.now() + 3_600_000), scopes: [] }),
    });
  });

  it("exports the user's mail and AI results decrypted, without tokens, for one download", async () => {
    const threadId = (await saveThread(
      { db: handle.db, contentKeys, mailbox: { id: mailboxId, userId, email: ME }, followUpDays: 3, now: NOW },
      "t1",
      [meta({ subject: "Q3 review", snippet: "Can we move the review to 3pm?" })],
    ))!;
    const itemId = uuidv7();
    await handle.db.insert(schema.actionItems).values({ id: itemId, userId, threadId, ...sealActionItem(contentKeys, itemId, "Confirm 3pm"), source: "ai" });

    const job = { userId, exportId: uuidv7() };
    expect(await runExportJob(deps(), job)).toBe("skipped"); // not started
    await startExport(redis, job);
    expect(await exportState(redis, userId, job.exportId)).toBe("pending");
    expect(await takeExport(deps(), userId, job.exportId)).toBeNull();

    expect(await runExportJob(deps(), job)).toBe("ready");
    const stored = (await redis.get(exportKey(userId, job.exportId)))!;
    expect(stored).not.toMatch(/Q3 review|Confirm 3pm/);

    const text = (await takeExport(deps(), userId, job.exportId))!;
    expect(await takeExport(deps(), userId, job.exportId)).toBeNull();
    expect(text).not.toMatch(/secret-access|secret-refresh|history-1|token/i);
    const data = JSON.parse(text) as UserExport;
    expect(data.format).toBe("clearbox-export-1");
    expect(data.user).toMatchObject({ id: userId, email: ME });
    expect(data.mailboxes).toEqual([expect.objectContaining({ id: mailboxId, provider: "gmail", email: ME })]);
    expect(data.threads).toEqual([expect.objectContaining({ id: threadId, subject: "Q3 review", preview: "Can we move the review to 3pm?" })]);
    expect(data.messages).toHaveLength(1);
    expect(data.classifications).toEqual([expect.objectContaining({ threadId, reason: expect.any(String) })]);
    expect(data.actionItems).toEqual([expect.objectContaining({ id: itemId, text: "Confirm 3pm" })]);
  });

  it("marks an export that kept failing, and builds nothing for a deleted account", async () => {
    const job = { userId, exportId: uuidv7() };
    await startExport(redis, job);
    await failExportJob(redis, job);
    expect(await exportState(redis, userId, job.exportId)).toBe("failed");

    const gone = { userId, exportId: uuidv7() };
    await startExport(redis, gone);
    await handle.db.delete(schema.users);
    expect(await runExportJob(deps(), gone)).toBe("skipped");
  });
});
