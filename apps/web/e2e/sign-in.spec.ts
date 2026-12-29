import { expect, test } from "@playwright/test";

test.describe("sign-in page", () => {
  test("offers Google and Microsoft only @mobile", async ({ page }) => {
    await page.goto("/sign-in");
    await expect(page.getByRole("heading", { name: "Sign in to Clearbox" })).toBeVisible();
    const main = page.getByRole("main");
    await expect(main.getByRole("link", { name: /^Continue with/ })).toHaveCount(2);
    await expect(main.getByRole("link", { name: "Continue with Google" })).toBeVisible();
    await expect(main.getByRole("link", { name: "Continue with Microsoft" })).toBeVisible();
  });

  test("explains an error from the API in plain words", async ({ page }) => {
    await page.goto("/sign-in?error=email_in_use");
    await expect(page.getByRole("main").getByRole("alert")).toContainText("already has a Clearbox account");
  });

  test("shows a general message for an unknown error code", async ({ page }) => {
    await page.goto("/sign-in?error=something_new");
    await expect(page.getByRole("main").getByRole("alert")).toHaveText("Sign-in didn't complete. Try again.");
  });

  test("never sends the user off-site after sign-in", async ({ page }) => {
    await page.goto("/sign-in?next=//evil.example");
    // In mock mode the sign-in link goes straight to the "next" path.
    await expect(page.getByRole("link", { name: "Continue with Google" })).toHaveAttribute("href", "/");
  });
});
