import { test, expect } from '../fixtures/test.ts';
import { openHeaderMenu, openSettings } from './header-menu.ts';

test.describe('UI scale', () => {
  test('header menu UI Scale stepper spans 50-200%, scales the page, persists, and resets', async ({ page }) => {
    // 1600px stays >= 768px effective even at 200%, so the Compact layout (and its header menu) remains.
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto('/');
    const zoom = () => page.evaluate(() => document.documentElement.style.zoom);
    const stored = () => page.evaluate(() => localStorage.getItem('ui-scale'));
    const value = page.getByTestId('ui-scale-value');

    await openHeaderMenu(page);
    await expect(value).toHaveText('100%');
    await expect(page.getByRole('button', { name: 'Reset UI scale' })).toBeDisabled();

    await page.getByRole('button', { name: 'Increase UI scale' }).click();
    await page.getByRole('button', { name: 'Increase UI scale' }).click();
    await expect(value).toHaveText('150%'); // menu stays open while stepping
    expect(await zoom()).toBe('1.5');
    expect(await stored()).toBe('1.5');

    await page.reload();
    expect(await zoom()).toBe('1.5');

    // Menu closes on Escape.
    await openHeaderMenu(page);
    await expect(value).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(value).toHaveCount(0);

    await openHeaderMenu(page);
    await page.getByRole('button', { name: 'Reset UI scale' }).click();
    await expect(value).toHaveText('100%');
    expect(await zoom()).toBe('');
    expect(await stored()).toBe('1');

    for (let i = 0; i < 2; i++) await page.getByRole('button', { name: 'Decrease UI scale' }).click();
    await expect(value).toHaveText('50%');
    expect(await zoom()).toBe('0.5');
    await page.getByRole('button', { name: 'Reset UI scale' }).click();
    for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Increase UI scale' }).click();
    await expect(value).toHaveText('200%');
    expect(await zoom()).toBe('2');
    await page.getByRole('button', { name: 'Reset UI scale' }).click();
    expect(await zoom()).toBe('');
  });

  test('clamps an out-of-range stored scale from the old 75-300% range', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('ui-scale', '3'));
    await page.goto('/');
    expect(await page.evaluate(() => document.documentElement.style.zoom)).toBe('2');
    await page.evaluate(() => localStorage.removeItem('ui-scale'));
  });

  test('no longer has a Display tab in General Settings', async ({ page }) => {
    await page.goto('/');
    await openSettings(page);
    await expect(page.getByRole('button', { name: 'cw', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'display', exact: true })).toHaveCount(0);
  });

  test('switches to the Phone layout when scaling leaves under 768px of effective width', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 800 });
    // Seed only when absent: init scripts re-run on reload and would clobber the later value.
    await page.addInitScript(() => { if (!localStorage.getItem('ui-scale')) localStorage.setItem('ui-scale', '1.25'); }); // 800px effective
    await page.goto('/');
    await openHeaderMenu(page);
    await expect(page.getByRole('button', { name: 'Full Screen & Stay Awake' })).toHaveCount(0); // phone-only row
    await page.keyboard.press('Escape');

    await page.evaluate(() => localStorage.setItem('ui-scale', '2')); // 500px effective
    await page.reload();
    await openHeaderMenu(page);
    await expect(page.getByRole('button', { name: 'Full Screen & Stay Awake' })).toBeVisible();

    await page.evaluate(() => localStorage.removeItem('ui-scale'));
  });

  test('phone header menu has a UI Scale stepper that stays open while stepping', async ({ page }) => {
    // 320px stays < 768px effective across the whole 50-200% range (at 50% a 390px viewport
    // would have 780px and flip to the Compact layout).
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/');
    await page.getByTitle('Menu').first().click();

    const value = page.getByTestId('ui-scale-value');
    await expect(value).toHaveText('100%');
    await page.getByRole('button', { name: 'Increase UI scale' }).click();
    await expect(value).toHaveText('125%'); // menu still open
    expect(await page.evaluate(() => document.documentElement.style.zoom)).toBe('1.25');

    await page.getByRole('button', { name: 'Reset UI scale' }).click();
    await expect(value).toHaveText('100%');
    expect(await page.evaluate(() => document.documentElement.style.zoom)).toBe('');

    // Same 50-200% range as the compact layout.
    for (let i = 0; i < 2; i++) await page.getByRole('button', { name: 'Decrease UI scale' }).click();
    await expect(value).toHaveText('50%');
    await expect(page.getByRole('button', { name: 'Decrease UI scale' })).toBeDisabled();
    await page.getByRole('button', { name: 'Reset UI scale' }).click();
    for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Increase UI scale' }).click();
    await expect(value).toHaveText('200%');
    await expect(page.getByRole('button', { name: 'Increase UI scale' })).toBeDisabled();
    await page.getByRole('button', { name: 'Reset UI scale' }).click();
    await expect(value).toHaveText('100%');
  });
});
