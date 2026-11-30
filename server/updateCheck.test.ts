// @vitest-environment node
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInitialContext } from './context.ts';
import type { ServerContext } from './context.ts';
import { loadSettings, saveSettings } from './settings.ts';
import {
  checkForUpdate,
  isNewerVersion,
  manualCheckWaitMs,
  parseLatestRelease,
  parseVersion,
  setUpdateChecksEnabled,
  startUpdateChecks,
  stopUpdateChecks,
} from './updateCheck.ts';

const REPO_URL = 'https://github.com/jbdubbs/Rig-Control-Web/releases/tag/v1.6.0';

function makeCtx(version = '1.5.2'): { ctx: ServerContext; emitted: Array<{ id: string; event: string; payload: any }>; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rcw-update-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version }));
  const emitted: Array<{ id: string; event: string; payload: any }> = [];
  const io = { to: (id: string) => ({ emit: (event: string, payload: any) => emitted.push({ id, event, payload }) }) };
  const ctx = createInitialContext(io as any, dir, dir);
  ctx.authenticatedSockets.set('admin-sock', { callsign: 'ADMIN', role: 'admin', mustChangePassword: false } as any);
  ctx.authenticatedSockets.set('user-sock', { callsign: 'W1AW', role: 'regular', mustChangePassword: false } as any);
  return { ctx, emitted, dir };
}

function stubRelease(tag: string, htmlUrl = REPO_URL, ok = true, status = 200) {
  const fetchMock = vi.fn(async () => ({ ok, status, json: async () => ({ tag_name: tag, html_url: htmlUrl }) }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('parseVersion (#139)', () => {
  it('parses plain and v-prefixed versions', () => {
    expect(parseVersion('1.5.2')?.core).toEqual([1, 5, 2]);
    expect(parseVersion('v1.5.2')?.core).toEqual([1, 5, 2]);
  });
  it('keeps a prerelease suffix', () => {
    expect(parseVersion('1.5.3-test-129')).toEqual({ core: [1, 5, 3], prerelease: 'test-129' });
  });
  it('rejects legacy date-style tags, unknown and non-strings', () => {
    expect(parseVersion('v06.15.2026-BetaFinal')).toBeNull();
    expect(parseVersion('unknown')).toBeNull();
    expect(parseVersion(undefined)).toBeNull();
    expect(parseVersion(5)).toBeNull();
  });
});

describe('isNewerVersion (#139)', () => {
  it.each([
    ['1.5.3', '1.5.2', true],
    ['1.6.0', '1.5.9', true],
    ['2.0.0', '1.99.99', true],
    ['1.5.2', '1.5.2', false],
    ['1.5.1', '1.5.2', false],
    ['1.10.0', '1.9.0', true], // numeric, not lexical
    ['1.5.3', '1.5.3-test-129', true], // release beats its own prerelease build
    ['1.5.2', '1.5.3-test-129', false], // a newer test build is not out of date
    ['1.5.3', 'unknown', false],
    ['garbage', '1.5.2', false],
  ])('remote %s vs local %s -> %s', (remote, local, expected) => {
    expect(isNewerVersion(remote, local)).toBe(expected);
  });
});

describe('parseLatestRelease (#139)', () => {
  it('accepts a release on this repo and strips the v', () => {
    expect(parseLatestRelease({ tag_name: 'v1.6.0', html_url: REPO_URL })).toEqual({ latestVersion: '1.6.0', url: REPO_URL });
  });
  it('rejects an html_url outside this repo', () => {
    expect(parseLatestRelease({ tag_name: 'v1.6.0', html_url: 'https://evil.example/x' })).toBeNull();
    expect(parseLatestRelease({ tag_name: 'v1.6.0', html_url: 'javascript:alert(1)' })).toBeNull();
  });
  it('rejects missing or malformed fields', () => {
    expect(parseLatestRelease(null)).toBeNull();
    expect(parseLatestRelease({})).toBeNull();
    expect(parseLatestRelease({ tag_name: 'nightly', html_url: REPO_URL })).toBeNull();
    expect(parseLatestRelease({ tag_name: 'v1.6.0' })).toBeNull();
  });
});

describe('checkForUpdate (#139)', () => {
  it('records a newer release and pushes it to admins only', async () => {
    const { ctx, emitted } = makeCtx('1.5.2');
    stubRelease('v1.6.0');
    await checkForUpdate(ctx);
    expect(ctx.updateInfo).toEqual({ latestVersion: '1.6.0', url: REPO_URL });
    expect(ctx.updateLastChecked).toBeGreaterThan(0);
    expect(emitted.map(e => e.id)).toEqual(['admin-sock']);
    expect(emitted[0].event).toBe('admin:update-info');
    expect(emitted[0].payload).toMatchObject({ available: true, latestVersion: '1.6.0', currentVersion: '1.5.2', error: null });
  });

  it('reports no update when already current', async () => {
    const { ctx } = makeCtx('1.5.2');
    stubRelease('v1.5.2');
    await checkForUpdate(ctx);
    expect(ctx.updateInfo).toBeNull();
    expect(ctx.updateCheckError).toBeNull();
  });

  it('clears an earlier result when the current version catches up', async () => {
    const { ctx, dir } = makeCtx('1.5.2');
    stubRelease('v1.6.0');
    await checkForUpdate(ctx);
    expect(ctx.updateInfo).not.toBeNull();
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '1.6.0' }));
    await checkForUpdate(ctx);
    expect(ctx.updateInfo).toBeNull();
  });

  it('keeps the previous result and records the error on a non-2xx response', async () => {
    const { ctx, emitted } = makeCtx('1.5.2');
    stubRelease('v1.6.0');
    await checkForUpdate(ctx);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stubRelease('v1.7.0', REPO_URL, false, 403);
    await checkForUpdate(ctx);
    expect(ctx.updateInfo?.latestVersion).toBe('1.6.0');
    expect(ctx.updateCheckError).toContain('403');
    expect(emitted.at(-1)!.payload.error).toContain('403');
  });

  it('records an error for a malformed payload', async () => {
    const { ctx } = makeCtx('1.5.2');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stubRelease('v1.6.0', 'https://evil.example/x');
    await checkForUpdate(ctx);
    expect(ctx.updateInfo).toBeNull();
    expect(ctx.updateCheckError).toBeTruthy();
  });

  it('does not fetch when checks are disabled', async () => {
    const { ctx } = makeCtx('1.5.2');
    ctx.updateChecksEnabled = false;
    const fetchMock = stubRelease('v1.6.0');
    await checkForUpdate(ctx);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('survives a network failure', async () => {
    const { ctx } = makeCtx('1.5.2');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    await expect(checkForUpdate(ctx)).resolves.toBeUndefined();
    expect(ctx.updateCheckError).toBe('offline');
  });
});

describe('manualCheckWaitMs (#139)', () => {
  afterEach(() => { delete process.env.RCW_UPDATE_CHECK_MIN_GAP_MS; });

  it('is 0 before any check has run', () => {
    expect(manualCheckWaitMs(makeCtx().ctx)).toBe(0);
  });
  it('counts down the 60 s gap since the last check', () => {
    const { ctx } = makeCtx();
    ctx.updateLastChecked = 1_000_000;
    expect(manualCheckWaitMs(ctx, 1_000_000 + 20_000)).toBe(40_000);
    expect(manualCheckWaitMs(ctx, 1_000_000 + 60_000)).toBe(0);
    expect(manualCheckWaitMs(ctx, 1_000_000 + 90_000)).toBe(0);
  });
  it('honors the RCW_UPDATE_CHECK_MIN_GAP_MS override', () => {
    process.env.RCW_UPDATE_CHECK_MIN_GAP_MS = '0';
    const { ctx } = makeCtx();
    ctx.updateLastChecked = 1_000_000;
    expect(manualCheckWaitMs(ctx, 1_000_001)).toBe(0);
  });
});

describe('timers and toggle (#139)', () => {
  it('checks 30 s after start, then every 24 h, and stops cleanly', async () => {
    vi.useFakeTimers();
    const { ctx } = makeCtx('1.5.2');
    const fetchMock = stubRelease('v1.6.0');
    startUpdateChecks(ctx);
    expect(fetchMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    stopUpdateChecks(ctx);
    expect(ctx.updateCheckTimer).toBeNull();
    await vi.advanceTimersByTimeAsync(48 * 3_600_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not start when disabled', () => {
    vi.useFakeTimers();
    const { ctx } = makeCtx();
    ctx.updateChecksEnabled = false;
    startUpdateChecks(ctx);
    expect(ctx.updateCheckTimer).toBeNull();
    expect(ctx.updateInitialTimer).toBeNull();
  });

  it('disabling drops the cached result, stops timers and tells admins', async () => {
    const { ctx, emitted } = makeCtx('1.5.2');
    stubRelease('v1.6.0');
    await checkForUpdate(ctx);
    startUpdateChecks(ctx);
    emitted.length = 0;
    setUpdateChecksEnabled(ctx, false);
    expect(ctx.updateInfo).toBeNull();
    expect(ctx.updateCheckTimer).toBeNull();
    expect(emitted[0].payload).toMatchObject({ enabled: false, available: false });
    stopUpdateChecks(ctx);
  });

  it('ignores a response that lands after the toggle was switched off', async () => {
    const { ctx } = makeCtx('1.5.2');
    let release!: (v: unknown) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise(r => { release = r; })));
    const pending = checkForUpdate(ctx);
    setUpdateChecksEnabled(ctx, false);
    release({ ok: true, status: 200, json: async () => ({ tag_name: 'v1.6.0', html_url: REPO_URL }) });
    await pending;
    expect(ctx.updateInfo).toBeNull();
  });
});

describe('updateChecksEnabled persistence (#139)', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rcw-settings-')); });

  it('defaults to on when settings.json predates the field', () => {
    const { ctx } = makeCtx();
    const file = path.join(dir, 'settings.json');
    fs.writeFileSync(file, JSON.stringify({ headerText: 'x' }));
    ctx.updateChecksEnabled = false;
    loadSettings(ctx, file);
    expect(ctx.updateChecksEnabled).toBe(true);
  });

  it('round-trips an explicit disable', () => {
    const { ctx } = makeCtx();
    const file = path.join(dir, 'settings.json');
    ctx.updateChecksEnabled = false;
    saveSettings(ctx, file);
    ctx.updateChecksEnabled = true;
    loadSettings(ctx, file);
    expect(ctx.updateChecksEnabled).toBe(false);
  });
});
