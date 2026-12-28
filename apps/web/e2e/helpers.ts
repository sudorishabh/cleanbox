import { expect, type Page } from "@playwright/test";

/** Connects the demo Gmail account through onboarding and lands on the dashboard. */
export async function connectGmail(page: Page) {
  await page.goto("/");
  await expect(page).toHaveURL(/\/onboarding/);
  await page.getByRole("button", { name: "Connect your first account" }).click();
  await page.getByRole("button", { name: /Sign in with your Google account/ }).click();
  await page.getByRole("button", { name: "Allow access" }).click();
  await page.getByRole("button", { name: "Go to my dashboard" }).click({ timeout: 20_000 });
  await expect(page).toHaveURL(/\/dashboard/);
}
