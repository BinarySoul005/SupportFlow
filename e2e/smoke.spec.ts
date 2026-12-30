import { expect, test } from '@playwright/test';

test('loads the live health endpoint in a browser', async ({ page }) => {
  const response = await page.goto('/health/live');
  expect(response?.status()).toBe(200);
  await expect(page.locator('body')).toContainText('"status":"ok"');
});
