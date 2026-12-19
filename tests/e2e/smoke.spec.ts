import { test, expect } from '@playwright/test';

test.describe('TransferIQ smoke flow', () => {
  test('loads topbar, station catalog, and topbar alert menus', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'TransferIQ' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Plan your trip' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Will you make your connection?' })).toBeVisible();
    await page.getByRole('button', { name: 'Alerts' }).click();
    await expect(page.getByRole('heading', { name: 'Connection alerts' })).toBeVisible();
    await page.getByRole('button', { name: 'Alert history' }).click();
    await expect(page.getByRole('heading', { name: 'Alert history' })).toBeVisible();
  });

  test('selects stations, evaluates trip, and shows split Leg 1 / Leg 2 route tracks', async ({ page }) => {
    await page.goto('/');

    const origin = page.getByLabel('Start station');
    await origin.click();
    await origin.fill('NDLS');
    await origin.press('Enter');

    const interchange = page.getByLabel('Change station');
    await interchange.click();
    await interchange.fill('CNB');
    await interchange.press('Enter');

    const destination = page.getByLabel('Destination station');
    await destination.click();
    await destination.fill('LKO');
    await destination.press('Enter');

    const leg1 = page.getByLabel('First train number');
    await leg1.click();
    await leg1.fill('12004');
    await leg1.press('Enter');

    const leg2 = page.getByLabel('Second train number');
    await leg2.click();
    await leg2.fill('12420');
    await leg2.press('Enter');

    await expect(page.getByText(/First train route from NDLS to CNB/i).or(page.locator('[aria-label*="First train route"]'))).toBeVisible();
    await expect(page.locator('[aria-label*="Second train route"]')).toBeVisible();
  });

  test('toggles light and dark theme', async ({ page }) => {
    await page.goto('/');
    const toggle = page.getByRole('button', { name: /switch to (dark|light) theme/i });
    const initial = await page.locator('html').getAttribute('data-theme');
    await toggle.click();
    const next = await page.locator('html').getAttribute('data-theme');
    expect(next).not.toBe(initial);
  });
});
