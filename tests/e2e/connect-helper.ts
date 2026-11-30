import { type Page } from '@playwright/test';
import type { DummyRigctld } from '../fixtures/rigctld-dummy.ts';
import { openSettings, clickConnect, expectConnected, clickDisconnect, expectDisconnected } from './header-menu.ts';

/** Points the app's Settings modal at a running Dummy rigctld and connects,
 *  via the real UI — the same boilerplate every rig-status e2e spec repeats. */
export async function connectToDummy(page: Page, dummy: DummyRigctld): Promise<void> {
  await openSettings(page);
  // Scoped by label text: the modal also has a "Listen Address" field
  // (rigctld's own bind address) with the same 127.0.0.1 placeholder.
  await page
    .locator('div.space-y-1:has(label:text-is("Host Address")) input')
    .fill('127.0.0.1');
  await page
    .locator('div.space-y-1:has(label:text-is("Port")) input[type="number"]')
    .fill(String(dummy.port));
  await page.locator('button:has(svg.lucide-x)').click();

  await clickConnect(page);
  await expectConnected(page, 10_000);
}

/** Disconnects cleanly before the Dummy rigctld process is stopped in
 *  afterAll — all e2e specs share one server process for the run, and an
 *  abrupt process kill while still "connected" reads as an unexpected drop,
 *  triggering the server's 5s auto-reconnect loop against a port that no
 *  longer exists and interfering with whichever spec runs next. */
export async function disconnectFromDummy(page: Page): Promise<void> {
  await clickDisconnect(page);
  await expectDisconnected(page, 5_000);
}
