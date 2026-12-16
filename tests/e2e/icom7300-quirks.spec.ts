import path from 'path';
import { fileURLToPath } from 'url';
import net from 'net';
import { test, expect } from '../fixtures/test.ts';
import { startDummyRigctld, type DummyRigctld } from '../fixtures/rigctld-dummy.ts';
import { startIcom7300Proxy, type Icom7300Proxy } from '../fixtures/icom7300-proxy.ts';
import { connectToDummy, disconnectFromDummy } from './connect-helper.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

/** One command straight to the real Dummy rigctld (the proxy isn't involved). */
function rigctlOnce(port: number, command: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port });
    sock.once('error', reject);
    sock.on('data', (d) => {
      if (/RPRT -?\d+/.test(d.toString())) { sock.destroy(); resolve(); }
    });
    sock.write(command + '\n');
  });
}

// Issue #140: three IC-7300 / IC-7300MK2 problems that Hamlib's Dummy rig can't show, so
// tests/fixtures/icom7300-proxy.ts plays the radio's side of each one in front of a real rigctld.
test.describe('IC-7300 quirks (#140)', () => {
  test.setTimeout(90_000);
  let dummy: DummyRigctld;
  let proxy: Icom7300Proxy;
  const proxied = { port: 0 } as unknown as DummyRigctld;

  test.beforeAll(async () => {
    dummy = await startDummyRigctld(REPO_ROOT);
    // AGC starts on SLOW with a 0.5 s time constant, so one click reaches OFF.
    proxy = await startIcom7300Proxy(dummy.port, REPO_ROOT, { initialAgc: 3, initialSeconds: 0.5 });
    proxied.port = proxy.port;
    // The Dummy rig starts in FM, which has no AGC time constant. A real IC-7300 would be in SSB.
    await rigctlOnce(dummy.port, '+M USB 2400');
  });

  test.afterAll(async () => {
    await proxy.stop();
    await dummy.stop();
  });

  test('a refused TUNE shows an error but stays connected', async ({ page }) => {
    await page.goto('/');
    await connectToDummy(page, proxied);

    await expect(page.getByRole('button', { name: 'VFO B', exact: true })).toBeEnabled({ timeout: 10_000 });

    await page.getByTestId('controls-tune-button').click();
    await expect(page.getByText('Failed to execute VFO operation: TUNE')).toBeVisible({ timeout: 10_000 });
    // Still connected: rig controls stay enabled, and the VFO controls keep working.
    await expect(page.getByTestId('controls-tune-button')).toBeEnabled();
    await expect(page.getByRole('button', { name: 'VFO B', exact: true })).toBeEnabled();

    await disconnectFromDummy(page);
  });

  test('VFO B and SPLIT work although the radio cannot report its VFO', async ({ page }) => {
    await page.goto('/');
    await connectToDummy(page, proxied);

    const vReads = () => proxy.sent.filter((c) => c === 'v').length;
    const vfoA = page.getByRole('button', { name: 'VFO A', exact: true });
    const vfoB = page.getByRole('button', { name: 'VFO B', exact: true });
    const split = page.getByRole('button', { name: 'SPLIT', exact: true });
    await expect(vfoB).toBeEnabled({ timeout: 10_000 });
    await expect(split).toBeEnabled();
    const probeReads = vReads(); // the connect probe; nothing after it may ask the radio for the VFO
    // The reason the buttons would otherwise look odd is explained on hover.
    await expect(vfoB).toHaveAttribute('title', /tracks the active VFO/);

    // Select VFO B: the radio gets it, no error shows, and it is still B after the next polls
    // (the server must not fall back to a VFO it cannot read).
    await vfoB.click();
    await expect.poll(() => proxy.vfo(), { timeout: 10_000 }).toBe('VFOB');
    await expect(page.getByText('Failed to set VFO')).toHaveCount(0);
    await expect(vfoB).toHaveClass(/bg-blue-500 /, { timeout: 10_000 });
    await page.waitForTimeout(5000);
    await expect(vfoB).toHaveClass(/bg-blue-500 /);
    expect(vReads()).toBe(probeReads);

    // Split on, then off. The radio keeps the state; the button follows it.
    await split.click();
    await expect.poll(() => proxy.split().on, { timeout: 10_000 }).toBe(true);
    await expect(split).toHaveClass(/bg-red-500 text-white/, { timeout: 10_000 });
    await split.click();
    await expect.poll(() => proxy.split().on, { timeout: 10_000 }).toBe(false);
    await expect(page.getByText(/Failed to set (split )?VFO/)).toHaveCount(0);

    await vfoA.click();
    await expect.poll(() => proxy.vfo(), { timeout: 10_000 }).toBe('VFOA');

    await disconnectFromDummy(page);
  });

  test('the NB slider sends Hamlib the 0..1 value an Icom takes and reads it back on the 0..10 slider', async ({ page }) => {
    await page.goto('/');
    await connectToDummy(page, proxied);

    const slider = page.getByTestId('rflevels-nb-slider');
    await expect(slider).toBeEnabled({ timeout: 10_000 });
    await expect(slider).toHaveAttribute('max', '10');
    await slider.fill('10');

    await expect.poll(() => proxy.sent.includes('L NB 1'), { timeout: 10_000 }).toBe(true);
    expect(proxy.sent.some((c) => /^L NB (?:[2-9]|10)$/.test(c))).toBe(false);
    expect(proxy.nbLevel()).toBe(1);
    // Read back as 1.0 from the radio, shown as full scale on the slider.
    await expect(slider).toHaveValue('10', { timeout: 10_000 });

    await disconnectFromDummy(page);
  });

  test('AGC OFF uses the time constant and the old value is restored when a speed is picked', async ({ page }) => {
    await page.goto('/');
    await connectToDummy(page, proxied);

    const agc = page.getByTestId('controls-agc-button');
    await expect(agc).toBeEnabled({ timeout: 10_000 });
    // AGC is only read on the slow poll (every 10th cycle, ~20 s, and the cycle counter carries
    // over from earlier specs), so give the first real reading time to arrive.
    await expect(agc).toContainText('SLOW', { timeout: 30_000 });

    await agc.click();
    await expect(agc).toContainText('OFF', { timeout: 10_000 });
    await expect(page.getByText(/not available in/)).toHaveCount(0);
    // The button flips optimistically; wait for the radio side to actually change.
    await expect.poll(() => proxy.agcSeconds(), { timeout: 10_000 }).toBe(0);
    expect(proxy.sent).toContain('L AGC_TIME 0');
    expect(proxy.sent).not.toContain('L AGC 0'); // never tried on a rig known to reject it

    await agc.click(); // OFF -> FAST
    await expect(agc).toContainText('FAST', { timeout: 10_000 });
    await expect.poll(() => proxy.agcSeconds(), { timeout: 10_000 }).toBe(0.5); // zeroed slot is back

    await disconnectFromDummy(page);
  });
});
