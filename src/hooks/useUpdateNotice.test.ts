import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { Socket } from 'socket.io-client';
import { shouldShowUpdateNotice, useUpdateNotice, type UpdateInfo } from './useUpdateNotice';
import { nsKey } from './useAuth';

class StubSocket {
  private handlers = new Map<string, Set<(...a: any[]) => void>>();
  emit = vi.fn();
  on(e: string, h: (...a: any[]) => void) {
    if (!this.handlers.has(e)) this.handlers.set(e, new Set());
    this.handlers.get(e)!.add(h);
  }
  off(e: string, h: (...a: any[]) => void) { this.handlers.get(e)?.delete(h); }
  serverEmit(e: string, d: unknown) { this.handlers.get(e)?.forEach(h => h(d)); }
}

const info = (latestVersion: string | null, over: Partial<UpdateInfo> = {}): UpdateInfo => ({
  enabled: true,
  currentVersion: '1.5.2',
  available: latestVersion !== null,
  latestVersion,
  url: latestVersion ? `https://github.com/jbdubbs/Rig-Control-Web/releases/tag/v${latestVersion}` : null,
  checkedAt: 1,
  error: null,
  ...over,
});

describe('shouldShowUpdateNotice (#139)', () => {
  it('shows when nothing was dismissed', () => {
    expect(shouldShowUpdateNotice(info('1.6.0'), null)).toBe(true);
  });
  it('hides the dismissed version', () => {
    expect(shouldShowUpdateNotice(info('1.6.0'), '1.6.0')).toBe(false);
  });
  it('reappears only for a strictly newer release', () => {
    expect(shouldShowUpdateNotice(info('1.6.1'), '1.6.0')).toBe(true);
    expect(shouldShowUpdateNotice(info('1.5.9'), '1.6.0')).toBe(false);
  });
  it('hides when there is no update or checks are off', () => {
    expect(shouldShowUpdateNotice(null, null)).toBe(false);
    expect(shouldShowUpdateNotice(info(null), null)).toBe(false);
    expect(shouldShowUpdateNotice(info('1.6.0', { enabled: false }), null)).toBe(false);
  });
});

describe('useUpdateNotice (#139)', () => {
  beforeEach(() => localStorage.clear());

  const setup = (callsign = 'ADMIN', isAdmin = true, authenticated = true, socket = new StubSocket()) => {
    const ns = (k: string) => nsKey(callsign, k);
    const hook = renderHook(() => useUpdateNotice(socket as unknown as Socket, ns, callsign, isAdmin, authenticated));
    return { socket, ...hook };
  };

  it('asks for the state and shows the notice once the server answers', () => {
    const { socket, result } = setup();
    expect(socket.emit).toHaveBeenCalledWith('admin:get-update-info');
    expect(result.current.show).toBe(false);
    act(() => socket.serverEmit('admin:update-info', info('1.6.0')));
    expect(result.current.show).toBe(true);
  });

  it('never subscribes or asks for non-admins', () => {
    const { socket, result } = setup('W1AW', false);
    expect(socket.emit).not.toHaveBeenCalled();
    act(() => socket.serverEmit('admin:update-info', info('1.6.0')));
    expect(result.current.show).toBe(false);
  });

  it('does nothing before authentication', () => {
    const { socket } = setup('ADMIN', true, false);
    expect(socket.emit).not.toHaveBeenCalled();
  });

  it('dismiss hides it, persists per callsign, and survives a remount', () => {
    const { socket, result, unmount } = setup();
    act(() => socket.serverEmit('admin:update-info', info('1.6.0')));
    act(() => result.current.dismiss());
    expect(result.current.show).toBe(false);
    expect(localStorage.getItem('ADMIN:update-dismissed-version')).toBe('1.6.0');
    unmount();

    const again = setup();
    act(() => again.socket.serverEmit('admin:update-info', info('1.6.0')));
    expect(again.result.current.show).toBe(false);
  });

  it('a newer release brings the notice back after a dismissal', () => {
    const { socket, result } = setup();
    act(() => socket.serverEmit('admin:update-info', info('1.6.0')));
    act(() => result.current.dismiss());
    act(() => socket.serverEmit('admin:update-info', info('1.6.1')));
    expect(result.current.show).toBe(true);
  });

  it("one admin's dismissal does not hide it for another callsign", () => {
    const a = setup('ADMIN');
    act(() => a.socket.serverEmit('admin:update-info', info('1.6.0')));
    act(() => a.result.current.dismiss());
    const b = setup('SECOND');
    act(() => b.socket.serverEmit('admin:update-info', info('1.6.0')));
    expect(b.result.current.show).toBe(true);
  });

  it('turning checks off clears the notice', () => {
    const { socket, result } = setup();
    act(() => socket.serverEmit('admin:update-info', info('1.6.0')));
    act(() => socket.serverEmit('admin:update-info', info(null, { enabled: false })));
    expect(result.current.show).toBe(false);
  });
});
