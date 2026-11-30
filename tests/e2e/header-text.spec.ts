import path from 'path';
import { fileURLToPath } from 'url';
import { test, expect, type Page } from '../fixtures/test.ts';
import { startDummyRigctld, type DummyRigctld } from '../fixtures/rigctld-dummy.ts';
import { connectToDummy, disconnectFromDummy } from './connect-helper.ts';
import { openSettings } from './header-menu.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

// Issue #136: the admin-set radio name/location shown in the header for every user.
// The server process (and settings.json) is shared by every spec, so each test leaves the text cleared.
test.describe('Header custom text (#136)', () => {
  const closeSettings = (page: Page) => page.locator('button:has(svg.lucide-x)').click();

  async function openAdminTab(page: Page) {
    await openSettings(page);
    await page.getByRole('button', { name: 'admin', exact: true }).click();
  }

  async function setHeaderText(page: Page, text: string) {
    await openAdminTab(page);
    await page.getByTestId('admin-header-text-input').fill(text);
    await page.getByTestId('admin-header-text-save').click();
    await closeSettings(page);
  }

  async function clearHeaderText(page: Page) {
    await openAdminTab(page);
    const clear = page.getByTestId('admin-header-text-clear');
    if (await clear.isEnabled()) await clear.click();
    await closeSettings(page);
  }

  test('shows for every client live, survives reload, and clears', async ({ page, context }) => {
    await page.goto('/');
    const other = await context.newPage();
    await other.goto('/');
    const text = 'FT-710 · Hartford, CT';

    try {
      await setHeaderText(page, text);
      await expect(page.getByTestId('header-custom-text')).toHaveText(text);
      // Pushed live to a client that did nothing.
      await expect(other.getByTestId('header-custom-text')).toHaveText(text);

      await page.reload();
      await expect(page.getByTestId('header-custom-text')).toHaveText(text);

      // The collapsed header shows it too.
      await page.getByTitle('Collapse header').click();
      await expect(page.getByTestId('header-custom-text')).toHaveText(text);
      await page.getByTitle('Expand header').click();

      await clearHeaderText(page);
      await expect(page.getByTestId('header-custom-text')).toHaveCount(0);
      await expect(other.getByTestId('header-custom-text')).toHaveCount(0);
    } finally {
      await other.close();
      await clearHeaderText(page);
    }
  });

  test('is limited to 50 characters and sanitized on the server', async ({ page }) => {
    await page.goto('/');
    try {
      await openAdminTab(page);
      const input = page.getByTestId('admin-header-text-input');
      await expect(input).toHaveAttribute('maxlength', '50');

      // The input's maxLength stops typing past 50; drop the attribute so the server's own limit is exercised.
      await input.evaluate((el) => el.removeAttribute('maxlength'));
      await input.fill(`  ${'A'.repeat(60)}  `);
      await page.getByTestId('admin-header-text-save').click();
      await closeSettings(page);
      await expect(page.getByTestId('header-custom-text')).toHaveText('A'.repeat(50));
    } finally {
      await clearHeaderText(page);
    }
  });

  test('is centered on the page, not between the logo and the menu, in both header states', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    const centerOffset = async () => {
      const header = await page.locator('header').first().boundingBox();
      const text = await page.getByTestId('header-custom-text').boundingBox();
      return (text!.x + text!.width / 2) - (header!.x + header!.width / 2);
    };
    try {
      await setHeaderText(page, 'Hartford, CT');
      await expect(page.getByTestId('header-custom-text')).toBeVisible();
      // The logo cluster is much wider than the menu cluster, so a flex-1 slot between them sits well off-center.
      expect(Math.abs(await centerOffset())).toBeLessThan(1.5);

      await page.getByTitle('Collapse header').click();
      await expect(page.getByTestId('header-custom-text')).toBeVisible();
      expect(Math.abs(await centerOffset())).toBeLessThan(1.5);
      await page.getByTitle('Expand header').click();
    } finally {
      await clearHeaderText(page);
    }
  });

  test('stays on one line with an ellipsis when it does not fit', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/');
    try {
      await setHeaderText(page, 'W'.repeat(50));
      const span = page.getByTestId('header-custom-text').locator('span');
      await expect(span).toBeVisible();
      const style = await span.evaluate((el) => {
        const cs = getComputedStyle(el);
        return {
          whiteSpace: cs.whiteSpace,
          textOverflow: cs.textOverflow,
          overflowing: el.scrollWidth > el.clientWidth,
          // A wrapped 50-char string would be several lines tall.
          singleLine: el.getBoundingClientRect().height < parseFloat(cs.lineHeight) * 1.5,
        };
      });
      expect(style).toEqual({ whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflowing: true, singleLine: true });
    } finally {
      await clearHeaderText(page);
    }
  });

  test.describe('yields to status notices', () => {
    test.setTimeout(90_000);
    let dummy: DummyRigctld;
    test.beforeAll(async () => { dummy = await startDummyRigctld(REPO_ROOT); });
    test.afterAll(async () => { await dummy.stop(); });

    test('yields only where a notice takes its slot (collapsed header), not the bar below the expanded one', async ({ page }) => {
      await page.goto('/');
      const keyerToggle = () =>
        page.getByText('Enable CW Keyer', { exact: true }).locator('xpath=../..').locator('button');
      const notice = page.getByText('Radio not in CW mode', { exact: false });
      let keyerWasEnabled = false;

      try {
        // Connect first: the settings modal reopens on the last-used tab, and connectToDummy expects RIGCTLD.
        await connectToDummy(page, dummy);

        // The keyer setting is shared server state (cw-keyer.spec.ts leaves it on), so read it, then
        // start from off so no notice is up yet.
        await openSettings(page);
        await page.getByRole('button', { name: 'cw', exact: true }).click();
        keyerWasEnabled = /bg-emerald-500/.test((await keyerToggle().getAttribute('class')) ?? '');
        if (keyerWasEnabled) await keyerToggle().click();
        await closeSettings(page);

        await setHeaderText(page, 'Shack radio');
        await expect(page.getByTestId('header-custom-text')).toHaveText('Shack radio');

        // Enable the keyer: the Dummy rig starts outside CW, so the amber notice shows and the
        // custom text steps aside.
        await openSettings(page);
        await page.getByRole('button', { name: 'cw', exact: true }).click();
        await keyerToggle().click();
        await closeSettings(page);
        await expect(notice.first()).toBeVisible();
        // Expanded: the notice has its own bar below the header, so it doesn't cover the text.
        await expect(page.getByTestId('header-custom-text')).toHaveText('Shack radio');

        // Collapsed: the notice's short text takes the same slot, so the custom text steps aside.
        await page.getByTitle('Collapse header').click();
        await expect(page.getByText('Not in CW mode')).toBeVisible();
        await expect(page.getByTestId('header-custom-text')).toHaveCount(0);
        await page.getByTitle('Expand header').click();

        // Condition clears (keyer off), and the text is still/again there.
        await openSettings(page);
        await page.getByRole('button', { name: 'cw', exact: true }).click();
        await keyerToggle().click();
        await closeSettings(page);
        await expect(notice).toHaveCount(0);
        await expect(page.getByTestId('header-custom-text')).toHaveText('Shack radio');
      } finally {
        // Restore the shared keyer setting before the next spec.
        await openSettings(page);
        await page.getByRole('button', { name: 'cw', exact: true }).click();
        const enabledNow = /bg-emerald-500/.test((await keyerToggle().getAttribute('class')) ?? '');
        if (enabledNow !== keyerWasEnabled) await keyerToggle().click();
        await closeSettings(page);
        await disconnectFromDummy(page);
        await clearHeaderText(page);
      }
    });
  });
});
