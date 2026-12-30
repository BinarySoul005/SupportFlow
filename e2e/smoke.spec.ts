import { mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';

mkdirSync('playwright-screenshots', { recursive: true });

test('loads the page and reads API health through the same-origin proxy', async ({
  page,
}, testInfo) => {
  const healthResponses: Array<{ url: string; headers: Record<string, string> }> = [];
  page.on('response', (response) => {
    if (new URL(response.url()).pathname === '/health/live') {
      healthResponses.push({ url: response.url(), headers: response.headers() });
    }
  });

  await page.goto('/');
  await expect(page.getByText('API is healthy.')).toBeVisible();

  expect(healthResponses.length).toBeGreaterThan(0);
  const health = healthResponses[0];
  expect(health?.url.startsWith('http://127.0.0.1:8080/')).toBe(true);
  expect(health?.headers['access-control-allow-origin']).toBeUndefined();

  const noHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );
  expect(noHorizontalOverflow).toBe(true);

  await page.screenshot({
    path: `playwright-screenshots/home-${testInfo.project.name}.png`,
    fullPage: true,
  });
});

test('shows the error state and retries with the Check again button by keyboard', async ({
  page,
}) => {
  await page.route('**/health/live', (route) => route.abort());
  await page.goto('/');

  const panel = page.getByRole('region', { name: 'API health' });
  const alert = panel.getByRole('alert');
  await expect(alert).toContainText('API health check failed.');

  await page.unroute('**/health/live');
  const retry = panel.getByRole('button', { name: 'Check again' });
  await expect(retry).toBeEnabled();

  await page.keyboard.press('Tab');
  await expect(retry).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(page.getByText('API is healthy.')).toBeVisible();
  await expect(alert).toHaveCount(0);
});
