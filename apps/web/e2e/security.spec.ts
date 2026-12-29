import { expect, test } from "@playwright/test";
import { connectGmail } from "./helpers";

test.describe("security headers", () => {
  test("every page is sent with a content security policy and can't be framed", async ({ request }) => {
    const res = await request.get("/sign-in");
    const headers = res.headers();
    expect(headers["content-security-policy"]).toContain("default-src 'self'");
    expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(headers["content-security-policy"]).toContain("object-src 'none'");
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["x-powered-by"]).toBeUndefined();
  });

  test("the app runs under the policy without breaking it", async ({ page }) => {
    const violations: string[] = [];
    page.on("console", (message) => {
      if (/Content Security Policy/i.test(message.text())) violations.push(message.text());
    });
    await connectGmail(page);
    for (const path of ["/inbox", "/calendar", "/settings"]) {
      await page.goto(path);
      await expect(page.getByRole("main")).toBeVisible();
    }
    expect(violations).toEqual([]);
  });
});
