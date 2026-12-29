import { expect, test } from "@playwright/test";

test.describe("privacy", () => {
  test("the policy is public and linked from sign-in @mobile", async ({ page }) => {
    await page.goto("/sign-in");
    await page.getByRole("link", { name: "privacy policy" }).click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(page.getByRole("heading", { level: 1, name: "Clearbox privacy policy" })).toBeVisible();
    for (const heading of ["What we store", "What we don't store", "How AI uses your email", "Taking your data with you", "Deleting your data"]) {
      await expect(page.getByRole("heading", { level: 2, name: heading })).toBeVisible();
    }
  });

  test("before connecting a mailbox, the user can read how their email is used", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Connect your first account" }).click();
    await page.getByRole("button", { name: /Sign in with your Google account/ }).click();
    await expect(page.getByRole("button", { name: "Allow access" })).toBeVisible();

    await expect(page.getByText("Attachments are never downloaded.")).toBeHidden();
    await page.getByText("How Clearbox uses your email").click();
    await expect(page.getByText("Attachments are never downloaded.", { exact: false })).toBeVisible();
    await page.getByRole("link", { name: "Read the privacy policy" }).click();
    await expect(page).toHaveURL(/\/privacy$/);
  });
});
