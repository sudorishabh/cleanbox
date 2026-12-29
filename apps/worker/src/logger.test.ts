import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createLogger } from "./logger";

function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, done) {
      lines.push(String(chunk));
      done();
    },
  });
  return { log: createLogger("info", stream), text: () => lines.join("\n") };
}

describe("worker logging", () => {
  it("redacts mail content and secrets, at the top level and nested", () => {
    const { log, text } = capture();
    log.info({ subject: "Confidential acquisition", job: { text: "Call Priya", refreshToken: "token-value" }, jobId: "42" }, "by hand");
    expect(text()).toContain('"jobId":"42"');
    for (const secret of ["Confidential", "Call Priya", "token-value"]) expect(text()).not.toContain(secret);
  });

  it("logs an error's type and code but never its message", () => {
    const { log, text } = capture();
    log.error({ err: Object.assign(new Error("Subject was: Confidential acquisition"), { code: "E_SYNC" }) }, "job failed");
    expect(text()).toContain('"code":"E_SYNC"');
    expect(text()).not.toContain("Confidential");
  });
});
