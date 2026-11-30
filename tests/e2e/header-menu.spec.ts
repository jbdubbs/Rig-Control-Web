import { test, expect } from '../fixtures/test.ts';
import { openHeaderMenu } from './header-menu.ts';

// Issues #132/#137: Compact and Phone share one header hamburger menu, and the
// settings row is plain "Settings" (the modal holds more than rigctld).
test.describe('Header menu', () => {
  test('compact header has only the menu and collapse buttons; menu holds the actions', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto('/');

    const header = page.locator('header').first();
    await expect(header.getByRole('button')).toHaveCount(2); // menu + collapse chevron
    await expect(header.getByTitle('Menu')).toBeVisible();
    await expect(header.getByTitle('Collapse header')).toBeVisible();

    await openHeaderMenu(page);
    for (const name of ['Connect', 'Settings', 'Edit Layout']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await expect(page.getByRole('button', { name: /Theme$/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Sign out/ })).toBeVisible();
    await expect(page.getByTestId('ui-scale-value')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Rigctld Settings' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Full Screen & Stay Awake' })).toHaveCount(0);
    // Issue #135: the plain window full-screen row is desktop-app only.
    await expect(page.getByRole('button', { name: 'Full Screen', exact: true })).toHaveCount(0);
  });

  test('Edit Layout in the menu toggles the compact layout editor', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto('/');
    await openHeaderMenu(page);
    await page.getByRole('button', { name: 'Edit Layout' }).click();
    await openHeaderMenu(page);
    await expect(page.getByRole('button', { name: 'Exit Layout Editor' })).toBeVisible();
    await page.getByRole('button', { name: 'Exit Layout Editor' }).click();
  });

  test('phone menu row is "Settings", not "Rigctld Settings"', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/');
    await openHeaderMenu(page);
    await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Rigctld Settings' })).toHaveCount(0);
  });
});
