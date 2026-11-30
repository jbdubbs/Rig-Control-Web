import path from 'path';
import { fileURLToPath } from 'url';
import { test, expect, type Locator } from '../fixtures/test.ts';
import { startDummyRigctld, type DummyRigctld } from '../fixtures/rigctld-dummy.ts';
import { connectToDummy, disconnectFromDummy } from './connect-helper.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

// Same technique as rf-levels-panel.spec.ts: Playwright can't drive a native range input's
// intermediate pointer events, so set .value and dispatch input/change, then wait past the
// component's 1000 ms commit debounce.
async function dragRangeTo(locator: Locator, value: number) {
  await locator.evaluate((el: HTMLInputElement, v: number) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, String(v));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

// Hamlib's Dummy rig advertises VOX/COMP/MON/LOCK/.../RIT/XIT/TONE/TSQL funcs, a +/-9.99 kHz RIT/XIT
// range and the 50-entry CTCSS list, but every other level has a degenerate 0..0/0 range, so the
// generic level sliders (MICGAIN etc.) have no real-rig coverage here; their rendering is covered
// by src/panels/RfLevelsPanel.test.tsx. The activeClass lookbehind is explained in controls-panel.spec.ts.
const activeClass = /(?<!hover:)border-emerald-500/;

test.describe('Configurable Controls / RF Levels against a real rigctld Dummy backend', () => {
  let dummy: DummyRigctld;

  test.beforeAll(async () => {
    dummy = await startDummyRigctld(REPO_ROOT);
  });

  test.afterAll(async () => {
    await dummy.stop();
  });

  test('new buttons are hidden by default, appear when ticked, work, and persist across reload', async ({ page }) => {
    await page.goto('/');
    await connectToDummy(page, dummy);

    await expect(page.getByTestId('controls-nb-button')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('controls-vox-button')).toHaveCount(0);
    await expect(page.getByTestId('controls-proc-button')).toHaveCount(0);

    await page.getByTestId('controls-settings-button').click();
    const dialog = page.getByTestId('panel-items-dialog');
    await expect(dialog).toBeVisible();
    // Existing buttons start ticked, new ones unticked.
    await expect(dialog.getByTestId('controls-item-ptt')).toBeChecked();
    await expect(dialog.getByTestId('controls-item-vox')).not.toBeChecked();
    await dialog.getByTestId('controls-item-vox').check();
    await dialog.getByTestId('controls-item-proc').check();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toHaveCount(0);

    const vox = page.getByTestId('controls-vox-button');
    const proc = page.getByTestId('controls-proc-button');
    await expect(vox).toBeEnabled({ timeout: 10_000 });
    await expect(proc).toBeEnabled();

    // VOX and PROC (Hamlib COMP) round-trip through set-func.
    for (const btn of [vox, proc]) {
      await btn.click();
      await expect(btn).toHaveClass(activeClass, { timeout: 10_000 });
      await btn.click();
      await expect(btn).not.toHaveClass(activeClass, { timeout: 10_000 });
    }

    // Choices are saved per user in the browser and survive a reload.
    await page.reload();
    await expect(page.getByTestId('controls-vox-button')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('controls-proc-button')).toBeVisible();

    // Hiding a built-in button works too, and Reset restores today's default set.
    await page.getByTestId('controls-settings-button').click();
    await page.getByTestId('controls-item-ptt').uncheck();
    await expect(page.getByTestId('controls-ptt-button')).toHaveCount(0);
    await page.getByTestId('panel-items-reset').click();
    await expect(page.getByTestId('controls-ptt-button')).toBeVisible();
    await expect(page.getByTestId('controls-vox-button')).toHaveCount(0);
    await page.getByRole('button', { name: 'Close' }).click();

    await disconnectFromDummy(page);
  });

  test('the server polls only the functions and levels that are enabled', async ({ page }) => {
    // Track the funcs/levels maps in every rig-status the server pushes.
    let latest: { funcs?: Record<string, boolean>; levels?: Record<string, number> } | null = null;
    page.on('websocket', (ws) => {
      ws.on('framereceived', (frame) => {
        const text = typeof frame.payload === 'string' ? frame.payload : '';
        if (!text.startsWith('42["rig-status"')) return;
        try {
          const [, status] = JSON.parse(text.slice(2));
          latest = { funcs: status.funcs, levels: status.levels };
        } catch { /* not a JSON event frame */ }
      });
    });

    await page.goto('/');
    await connectToDummy(page, dummy);
    await expect.poll(() => latest !== null, { timeout: 10_000 }).toBe(true);

    // Nothing enabled: the slow poll has run (it runs on the first cycle) but read no extras.
    expect(latest!.funcs ?? {}).toEqual({});
    expect(latest!.levels ?? {}).toEqual({});

    await page.getByTestId('controls-settings-button').click();
    await page.getByTestId('controls-item-vox').check();
    await page.getByTestId('panel-items-dialog').getByRole('button', { name: 'Close' }).click();
    await page.getByTestId('rflevels-settings-button').click();
    await page.getByTestId('rflevels-item-RIT').check();
    await page.getByTestId('panel-items-dialog').getByRole('button', { name: 'Close' }).click();

    // Enabling an item reads it right away, and only the enabled ones appear.
    await expect.poll(() => typeof latest?.funcs?.VOX, { timeout: 10_000 }).toBe('boolean');
    await expect.poll(() => typeof latest?.levels?.RIT, { timeout: 10_000 }).toBe('number');
    expect(Object.keys(latest!.funcs ?? {})).toEqual(['VOX']);
    expect(Object.keys(latest!.levels ?? {})).toEqual(['RIT']);

    await disconnectFromDummy(page);
  });

  test('TONE and TSQL each toggle through set-func', async ({ page }) => {
    await page.goto('/');
    await connectToDummy(page, dummy);

    await page.getByTestId('controls-settings-button').click();
    await page.getByTestId('controls-item-tone').check();
    await page.getByTestId('controls-item-tsql').check();
    await page.getByRole('button', { name: 'Close' }).click();

    // Each is toggled on its own: on a real radio they share one CT setting and exclude each other
    // (mirrored optimistically, unit-tested as applyFuncChange), but Hamlib's Dummy keeps them as
    // independent bits, so exclusivity can't be asserted against a poll here.
    for (const testId of ['controls-tone-button', 'controls-tsql-button']) {
      const btn = page.getByTestId(testId);
      await expect(btn).toBeEnabled({ timeout: 10_000 });
      await btn.click();
      await expect(btn).toHaveClass(activeClass, { timeout: 10_000 });
      await btn.click();
      await expect(btn).not.toHaveClass(activeClass, { timeout: 10_000 });
    }

    await disconnectFromDummy(page);
  });

  test('RF Levels: RIT offset and CTCSS tone rows round-trip and feed the button sub-labels', async ({ page }) => {
    await page.goto('/');
    await connectToDummy(page, dummy);

    // Show the RIT and TONE buttons so their sub-labels can be checked too.
    await page.getByTestId('controls-settings-button').click();
    await page.getByTestId('controls-item-rit').check();
    await page.getByTestId('controls-item-tone').check();
    await page.getByRole('button', { name: 'Close' }).click();

    await expect(page.getByTestId('rflevels-rit-slider')).toHaveCount(0);
    await expect(page.getByTestId('rflevels-ctcss-select')).toHaveCount(0);

    await page.getByTestId('rflevels-settings-button').click();
    const dialog = page.getByTestId('panel-items-dialog');
    await dialog.getByTestId('rflevels-item-RIT').check();
    await dialog.getByTestId('rflevels-item-CTCSS').check();
    await dialog.getByRole('button', { name: 'Close' }).click();

    const rit = page.getByTestId('rflevels-rit-slider');
    await expect(rit).toBeEnabled({ timeout: 10_000 });
    await dragRangeTo(rit, 120);
    await page.waitForTimeout(1500);
    await expect.poll(async () => parseFloat(await rit.inputValue()), { timeout: 10_000 }).toBe(120);
    await expect(page.getByTestId('controls-rit-sublabel')).toHaveText('+120 Hz', { timeout: 10_000 });

    await page.getByTestId('rflevels-rit-zero').click();
    await expect.poll(async () => parseFloat(await rit.inputValue()), { timeout: 10_000 }).toBe(0);
    await expect(page.getByTestId('controls-rit-sublabel')).toHaveText('0 Hz', { timeout: 10_000 });

    const tone = page.getByTestId('rflevels-ctcss-select');
    await expect(tone).toBeEnabled();
    await tone.selectOption('1000');
    await expect(tone).toHaveValue('1000', { timeout: 10_000 });
    await expect(page.getByTestId('controls-tone-sublabel')).toHaveText('100.0', { timeout: 10_000 });
    await tone.selectOption('0');
    await expect(tone).toHaveValue('0', { timeout: 10_000 });

    await disconnectFromDummy(page);
  });

  test('phone layout: one gear whose dialog carries both the buttons and the sliders', async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 800 });
    // Quick Controls starts collapsed on the phone layout; open it (keyed by callsign, like the layout).
    await page.addInitScript(() => {
      localStorage.setItem('phone-quickcontrols-collapsed', 'false');
      localStorage.setItem('ADMIN:phone-quickcontrols-collapsed', 'false');
    });
    await page.goto('/');
    await connectToDummy(page, dummy);

    await expect(page.getByTestId('controls-nb-button')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('controls-settings-button').click();
    const dialog = page.getByTestId('panel-items-dialog');
    await expect(dialog.getByTestId('controls-item-vox')).toBeVisible();
    await expect(dialog.getByTestId('rflevels-item-RIT')).toBeVisible();
    // Phone has no PTT button by default but it can be added.
    await expect(page.getByTestId('controls-ptt-button')).toHaveCount(0);
    await dialog.getByTestId('controls-item-ptt').check();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByTestId('controls-ptt-button')).toBeVisible();

    await disconnectFromDummy(page);
  });
});
