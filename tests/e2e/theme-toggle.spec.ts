import { test, expect } from '../fixtures/test.ts';
import { clickMenuItem } from './header-menu.ts';

test.describe('Light/dark theme toggle', () => {
  test('defaults to dark, toggles to light, and persists across reload', async ({ page }) => {
    await page.goto('/');
    const html = page.locator('html');
    await expect(html).toHaveAttribute('data-theme', 'dark');
    const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);

    await clickMenuItem(page, 'Light Theme');
    await expect(html).toHaveAttribute('data-theme', 'light');
    const lightBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(lightBg).not.toBe(darkBg);

    await page.reload();
    await expect(html).toHaveAttribute('data-theme', 'light');

    // Restore the default so later specs (shared browser storage state) see dark.
    await clickMenuItem(page, 'Dark Theme');
    await expect(html).toHaveAttribute('data-theme', 'dark');
  });
});
