import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

for (const scheme of ["light", "dark"] as const) {
  test(`benchmarks page shows the measured results (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/benchmarks");
    await expect(page.getByRole("heading", { name: "Flicker reduction by style" })).toBeVisible();
    await expect(page.locator(".flicker-bar")).toHaveCount(9);
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    expect(axe.violations.filter((v) => v.impact === "critical" || v.impact === "serious")).toEqual([]);
    await page.screenshot({ path: `test-results/benchmarks-${scheme}.png`, fullPage: true });
  });
}

test("boards page opens a new board", async ({ page }) => {
  await page.goto("/boards");
  await expect(page.getByText("anyone with a board's link can open it")).toBeVisible();
  await page.getByRole("button", { name: "New board" }).click();
  await expect(page).toHaveURL(/\/board\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId("connection-status")).toContainText("Live", { timeout: 15_000 });
});

for (const [typed, lands] of [
  ["/gallery", /\/#\/gallery$/],
  ["/webcam", /\/#\/webcam$/],
  ["/video", /\/#\/video-upload$/],
  ["/board", /\/boards$/],
] as const) {
  test(`${typed} leads to the right screen`, async ({ page }) => {
    await page.goto(typed);
    await expect(page).toHaveURL(lands);
    await expect(page.locator("main h1")).toBeVisible();
  });
}

test("an unknown address says so and offers a way back", async ({ page }) => {
  const res = await page.goto("/nope");
  expect(res!.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await page.getByRole("link", { name: "Studio" }).click();
  await expect(page.locator("#cta")).toBeVisible();
});
