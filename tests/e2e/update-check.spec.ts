import { test, expect, type Page } from '../fixtures/test.ts';
import { openSettings } from './header-menu.ts';
import { setLatestTag } from '../fixtures/update-fixture-server.ts';

// Issue #139: admin-only "update available" notice. The server checks the fixture in
// tests/fixtures/update-fixture-server.ts (never GitHub). The server process and settings.json are
// shared by every spec, so each test restores the fixture, re-checks so the server forgets any
// update, and leaves update checks enabled.
test.describe.serial('Automatic update check (#139)', () => {
  const NEWER = 'v99.0.0';
  const EVEN_NEWER = 'v99.1.0';

  // The notice's own dismiss button is also an X icon, so exclude it while a notice is showing.
  const closeSettings = (page: Page) =>
    page.locator('button:has(svg.lucide-x):not([data-testid="update-notice-dismiss"])').click();

  async function openAdminTab(page: Page) {
    await openSettings(page);
    await page.getByRole('button', { name: 'admin', exact: true }).click();
  }

  /** Runs a check from the Admin tab and waits for the server's answer. */
  async function checkNow(page: Page) {
    await openAdminTab(page);
    await page.getByTestId('admin-update-check-now').click();
    await expect(page.getByTestId('admin-update-check-now')).toHaveText('Check now');
    await closeSettings(page);
  }

  async function restore(page: Page) {
    await setLatestTag();
    await openAdminTab(page);
    const disable = page.getByTestId('admin-update-disable');
    if (await disable.isChecked()) await disable.click();
    await expect(disable).not.toBeChecked();
    await page.getByTestId('admin-update-check-now').click();
    await expect(page.getByTestId('admin-update-current')).toBeVisible();
    await closeSettings(page);
  }

  test('shows nothing while the install is current', async ({ page }) => {
    await page.goto('/');
    await checkNow(page);
    await expect(page.getByTestId('update-notice')).toHaveCount(0);
    await openAdminTab(page);
    await expect(page.getByTestId('admin-update-current')).toBeVisible();
  });

  test('notice appears for a newer release, links to it, and can be dismissed until a newer one', async ({ page }) => {
    await page.goto('/');
    try {
      await setLatestTag(NEWER);
      await checkNow(page);

      const notice = page.getByTestId('update-notice');
      await expect(notice).toContainText('99.0.0');
      await expect(page.getByTestId('update-notice-link')).toHaveAttribute('href', /releases\/tag\/v99\.0\.0$/);

      // The collapsed header shows it too.
      await page.getByTitle('Collapse header').click();
      await expect(page.getByTestId('update-notice')).toContainText('Update v99.0.0 available');
      await page.getByTitle('Expand header').click();

      await page.getByTestId('update-notice-dismiss').click();
      await expect(notice).toHaveCount(0);

      // Stays dismissed across a reload...
      await page.reload();
      await expect(page.getByTestId('update-notice')).toHaveCount(0);

      // ...but the Admin tab still reports the update.
      await openAdminTab(page);
      await expect(page.getByTestId('admin-update-available')).toContainText('99.0.0');
      await expect(page.getByTestId('admin-update-link')).toHaveAttribute('href', /releases\/tag\/v99\.0\.0$/);
      await closeSettings(page);

      // A newer release brings it back.
      await setLatestTag(EVEN_NEWER);
      await checkNow(page);
      await expect(page.getByTestId('update-notice')).toContainText('99.1.0');
    } finally {
      await restore(page);
    }
  });

  test('disabling update checks hides the notice and the Admin tab status', async ({ page }) => {
    await page.goto('/');
    try {
      await setLatestTag(NEWER);
      await checkNow(page);
      await expect(page.getByTestId('update-notice')).toBeVisible();

      await openAdminTab(page);
      await page.getByTestId('admin-update-disable').click();
      await expect(page.getByTestId('admin-update-disable')).toBeChecked();
      await expect(page.getByTestId('admin-update-check-now')).toBeDisabled();
      await expect(page.getByTestId('admin-update-available')).toHaveCount(0);
      await closeSettings(page);
      await expect(page.getByTestId('update-notice')).toHaveCount(0);

      // The choice is persisted by the server, so it survives a reload.
      await page.reload();
      await expect(page.getByTestId('update-notice')).toHaveCount(0);
      await openAdminTab(page);
      await expect(page.getByTestId('admin-update-disable')).toBeChecked();
      await closeSettings(page);
    } finally {
      await restore(page);
    }
  });
});
