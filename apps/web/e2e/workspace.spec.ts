import { expect, test } from "@playwright/test";
import { connectGmail } from "./helpers";

test.describe("mock workspace", () => {
  test("a first visit goes through onboarding to the dashboard @mobile", async ({ page }) => {
    await connectGmail(page);
    await expect(page.getByRole("main")).toBeVisible();
  });

  test("a banner says the mail is demo data @mobile", async ({ page }) => {
    await connectGmail(page);
    await page.goto("/inbox");
    await expect(page.getByRole("note", { name: "Demo data" })).toContainText("samples, not a real mailbox");
  });

  test("opening an email shows it, and marking it done takes it off the list", async ({ page }) => {
    await connectGmail(page);
    await page.goto("/inbox");

    const list = page.getByLabel("Email list");
    const first = list.getByRole("link").first();
    const href = await first.getAttribute("href");
    expect(href).toMatch(/^\/inbox\//);
    await first.click();

    await expect(page).toHaveURL(new RegExp(href!));
    await expect(page.getByRole("toolbar", { name: "Email actions" })).toBeVisible();
    await page.getByRole("button", { name: "Mark done" }).click();
    await expect(page.getByText(/Marked .*done/).first()).toBeVisible();
    await expect(list.locator(`a[href="${href}"]`)).toHaveCount(0);
  });

  test("settings show the demo tools and no sign-out in mock mode", async ({ page }) => {
    await connectGmail(page);
    await page.goto("/settings");
    await expect(page.getByRole("heading", { name: "Demo data" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Sign-in" })).toHaveCount(0);
  });

  test("the demo keeps connected accounts after a reload", async ({ page }) => {
    await connectGmail(page);
    await page.reload();
    await expect(page).toHaveURL(/\/dashboard/);
  });
});
