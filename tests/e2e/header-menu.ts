import { expect, type Page } from '@playwright/test';

/** The header hamburger menu (HeaderMenu) holds Connect, Settings, Edit Layout,
 *  Theme, UI Scale and Sign out for both the Compact and Phone layouts
 *  (issue #132). Its rows only exist in the DOM while it is open. */
export async function openHeaderMenu(page: Page): Promise<void> {
  await page.getByTitle('Menu').first().click();
}

/** Opens the menu and clicks one of its rows (the menu closes on click). */
export async function clickMenuItem(page: Page, name: string | RegExp): Promise<void> {
  await openHeaderMenu(page);
  await page.getByRole('button', { name, exact: typeof name === 'string' }).click();
}

export async function openSettings(page: Page): Promise<void> {
  await clickMenuItem(page, 'Settings');
}

export async function clickConnect(page: Page): Promise<void> {
  await clickMenuItem(page, 'Connect');
}

export async function clickDisconnect(page: Page): Promise<void> {
  await clickMenuItem(page, 'Disconnect');
}

/** Peeks at the menu to read the connection state, then closes it again. */
async function expectMenuRow(page: Page, shown: 'Connect' | 'Disconnect', timeout: number): Promise<void> {
  await openHeaderMenu(page);
  await expect(page.getByRole('button', { name: shown, exact: true })).toBeVisible({ timeout });
  await page.keyboard.press('Escape');
}

export async function expectConnected(page: Page, timeout = 10_000): Promise<void> {
  await expectMenuRow(page, 'Disconnect', timeout);
}

export async function expectDisconnected(page: Page, timeout = 5_000): Promise<void> {
  await expectMenuRow(page, 'Connect', timeout);
}
