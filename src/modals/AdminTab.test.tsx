import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import AdminTab, { formatDuration, formatUptime } from './AdminTab';

describe('formatUptime', () => {
  it('formats sub-minute durations as seconds only', () => {
    expect(formatUptime(0)).toBe('0s');
    expect(formatUptime(5000)).toBe('5s');
  });

  it('formats durations under an hour as minutes and seconds', () => {
    expect(formatUptime(65000)).toBe('1m 5s');
  });

  it('formats durations of an hour or more as hours, minutes, and seconds', () => {
    expect(formatUptime(3661000)).toBe('1h 1m 1s');
    expect(formatUptime(3600000)).toBe('1h 0m 0s');
  });

  it('truncates sub-second remainders', () => {
    expect(formatUptime(1999)).toBe('1s');
  });
});

describe('formatDuration', () => {
  it('formats identically to formatUptime', () => {
    expect(formatDuration(3661000)).toBe(formatUptime(3661000));
    expect(formatDuration(5000)).toBe('5s');
  });
});

function makeFakeSocket() {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  return {
    on: vi.fn((event: string, handler: (...args: any[]) => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(handler);
    }),
    off: vi.fn((event: string, handler: (...args: any[]) => void) => {
      listeners.get(event)?.delete(handler);
    }),
    emit: vi.fn(),
    __emitServerEvent(event: string, data: unknown) {
      listeners.get(event)?.forEach((h) => h(data));
    },
  } as any;
}

function seedOneUser(socket: ReturnType<typeof makeFakeSocket>) {
  act(() => {
    socket.__emitServerEvent('admin:users-list', {
      users: [{ callsign: 'N0CALL', role: 'regular', mustChangePassword: false, createdAt: '', createdBy: '' }],
    });
  });
}

describe('AdminTab mutation double-click guard', () => {
  it('does not emit a second admin:modify-user when Role is clicked again before the response arrives', () => {
    const socket = makeFakeSocket();
    render(<AdminTab socket={socket} callsign="ADMIN" />);
    seedOneUser(socket);

    const roleBtn = screen.getByTitle('Toggle role');
    fireEvent.click(roleBtn);
    fireEvent.click(roleBtn);

    const modifyCalls = socket.emit.mock.calls.filter((c: any[]) => c[0] === 'admin:modify-user');
    expect(modifyCalls.length).toBe(1);
    expect(roleBtn).toBeDisabled();
  });

  it('re-enables mutation buttons once admin:op-result arrives', () => {
    const socket = makeFakeSocket();
    render(<AdminTab socket={socket} callsign="ADMIN" />);
    seedOneUser(socket);

    const roleBtn = screen.getByTitle('Toggle role');
    fireEvent.click(roleBtn);
    expect(roleBtn).toBeDisabled();

    act(() => {
      socket.__emitServerEvent('admin:op-result', { ok: true });
    });

    expect(roleBtn).not.toBeDisabled();
  });

  it('disables an unrelated mutation button (Kick) while another operation is pending', () => {
    const socket = makeFakeSocket();
    render(<AdminTab socket={socket} callsign="ADMIN" />);
    act(() => {
      socket.__emitServerEvent('admin:sessions-list', {
        sessions: [{ socketId: 's1', callsign: 'N0CALL', role: 'regular', ip: '1.2.3.4', connectedAt: Date.now() }],
      });
    });
    seedOneUser(socket);

    fireEvent.click(screen.getByTitle('Toggle role'));

    const kickBtn = screen.getByRole('button', { name: 'Kick' });
    expect(kickBtn).toBeDisabled();

    const forceLogoutCalls = socket.emit.mock.calls.filter((c: any[]) => c[0] === 'admin:force-logout');
    fireEvent.click(kickBtn);
    expect(socket.emit.mock.calls.filter((c: any[]) => c[0] === 'admin:force-logout').length).toBe(forceLogoutCalls.length);
  });

  it('does not stay stuck disabled forever if no admin:op-result ever arrives (timeout fallback)', () => {
    vi.useFakeTimers();
    try {
      const socket = makeFakeSocket();
      render(<AdminTab socket={socket} callsign="ADMIN" />);
      seedOneUser(socket);

      const roleBtn = screen.getByTitle('Toggle role');
      fireEvent.click(roleBtn);
      expect(roleBtn).toBeDisabled();

      act(() => {
        vi.advanceTimersByTime(8000);
      });

      expect(roleBtn).not.toBeDisabled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('AdminTab header text (#136)', () => {
  const sysInfo = (headerText: string) => ({
    version: '1', uptime: 0, nodeVersion: 'v1', certExpiry: 'x', port: 3000, portSource: 'default',
    singleSessionPerUser: false, headerText,
  });

  it('seeds the input from the server, limits it to 50 chars, and emits the trimmed draft on Save', () => {
    const socket = makeFakeSocket();
    render(<AdminTab socket={socket} callsign="ADMIN" />);
    act(() => socket.__emitServerEvent('admin:system-info', sysInfo('Old name')));

    const input = screen.getByTestId('admin-header-text-input') as HTMLInputElement;
    expect(input.value).toBe('Old name');
    expect(input.maxLength).toBe(50);

    fireEvent.change(input, { target: { value: 'New name' } });
    fireEvent.click(screen.getByTestId('admin-header-text-save'));

    const calls = socket.emit.mock.calls.filter((c: any[]) => c[0] === 'admin:set-header-text');
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toEqual({ text: 'New name' });
  });

  it('keeps Save disabled until the draft differs, and Clear emits an empty string', () => {
    const socket = makeFakeSocket();
    render(<AdminTab socket={socket} callsign="ADMIN" />);
    act(() => socket.__emitServerEvent('admin:system-info', sysInfo('Shack')));

    expect((screen.getByTestId('admin-header-text-save') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('admin-header-text-clear'));

    const calls = socket.emit.mock.calls.filter((c: any[]) => c[0] === 'admin:set-header-text');
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toEqual({ text: '' });
  });
});

describe('AdminTab single-session toggle (#130)', () => {
  const sysInfo = (singleSessionPerUser: boolean) => ({
    version: '1', uptime: 0, nodeVersion: 'v1', certExpiry: 'x', port: 3000, portSource: 'default', singleSessionPerUser,
  });

  it('reflects the server state and emits admin:set-single-session once per click', () => {
    const socket = makeFakeSocket();
    render(<AdminTab socket={socket} callsign="ADMIN" />);
    act(() => socket.__emitServerEvent('admin:system-info', sysInfo(false)));

    const box = screen.getByLabelText(/Limit each user to one active session/) as HTMLInputElement;
    expect(box.checked).toBe(false);

    fireEvent.click(box);
    fireEvent.click(box);

    const calls = socket.emit.mock.calls.filter((c: any[]) => c[0] === 'admin:set-single-session');
    expect(calls.length).toBe(1);
    expect(calls[0][1]).toEqual({ enabled: true });
  });

  it('shows checked when the server reports the limit enabled', () => {
    const socket = makeFakeSocket();
    render(<AdminTab socket={socket} callsign="ADMIN" />);
    act(() => socket.__emitServerEvent('admin:system-info', sysInfo(true)));

    expect((screen.getByLabelText(/Limit each user to one active session/) as HTMLInputElement).checked).toBe(true);
  });
});

describe('AdminTab software updates (#139)', () => {
  const info = (over: Record<string, unknown> = {}) => ({
    enabled: true, currentVersion: '1.5.2', available: false, latestVersion: null, url: null, checkedAt: null, error: null, ...over,
  });
  const emitted = (socket: any, event: string) => socket.emit.mock.calls.filter((c: any[]) => c[0] === event);

  it('asks for the update state on mount', () => {
    const socket = makeFakeSocket();
    render(<AdminTab socket={socket} callsign="ADMIN" />);
    expect(emitted(socket, 'admin:get-update-info')).toHaveLength(1);
  });

  it('shows the release link when an update is available', () => {
    const socket = makeFakeSocket();
    render(<AdminTab socket={socket} callsign="ADMIN" />);
    act(() => socket.__emitServerEvent('admin:update-info', info({
      available: true, latestVersion: '1.6.0', url: 'https://github.com/jbdubbs/Rig-Control-Web/releases/tag/v1.6.0', checkedAt: 1,
    })));
    expect(screen.getByTestId('admin-update-available').textContent).toContain('1.6.0');
    expect(screen.getByTestId('admin-update-link').getAttribute('href')).toBe('https://github.com/jbdubbs/Rig-Control-Web/releases/tag/v1.6.0');
  });

  it('shows up to date once a check has run with no newer release', () => {
    const socket = makeFakeSocket();
    render(<AdminTab socket={socket} callsign="ADMIN" />);
    act(() => socket.__emitServerEvent('admin:update-info', info({ checkedAt: 1 })));
    expect(screen.getByTestId('admin-update-current')).toBeTruthy();
  });

  it('shows the last error', () => {
    const socket = makeFakeSocket();
    render(<AdminTab socket={socket} callsign="ADMIN" />);
    act(() => socket.__emitServerEvent('admin:update-info', info({ checkedAt: 1, error: 'GitHub returned HTTP 403' })));
    expect(screen.getByTestId('admin-update-error').textContent).toContain('403');
  });

  it('Check now emits once and is disabled until the server answers', () => {
    const socket = makeFakeSocket();
    render(<AdminTab socket={socket} callsign="ADMIN" />);
    act(() => socket.__emitServerEvent('admin:update-info', info()));
    const btn = screen.getByTestId('admin-update-check-now') as HTMLButtonElement;
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(emitted(socket, 'admin:check-for-updates')).toHaveLength(1);
    expect(btn.disabled).toBe(true);
    act(() => socket.__emitServerEvent('admin:update-info', info({ checkedAt: 2 })));
    expect(btn.disabled).toBe(false);
  });

  it('the disable checkbox reflects state and emits the inverse once per click', () => {
    const socket = makeFakeSocket();
    render(<AdminTab socket={socket} callsign="ADMIN" />);
    act(() => socket.__emitServerEvent('admin:update-info', info()));
    const box = screen.getByTestId('admin-update-disable') as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    fireEvent.click(box);
    const calls = emitted(socket, 'admin:set-update-checks');
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toEqual({ enabled: false });
  });

  it('shows checked and disables Check now when checks are off', () => {
    const socket = makeFakeSocket();
    render(<AdminTab socket={socket} callsign="ADMIN" />);
    act(() => socket.__emitServerEvent('admin:update-info', info({ enabled: false })));
    expect((screen.getByTestId('admin-update-disable') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByTestId('admin-update-check-now') as HTMLButtonElement).disabled).toBe(true);
  });

  it('tells the admin when Check now was throttled, and re-enables the button', () => {
    const socket = makeFakeSocket();
    render(<AdminTab socket={socket} callsign="ADMIN" />);
    act(() => socket.__emitServerEvent('admin:update-info', info({ checkedAt: 1 })));
    const btn = screen.getByTestId('admin-update-check-now') as HTMLButtonElement;
    fireEvent.click(btn);
    expect(screen.queryByTestId('admin-update-throttled')).toBeNull();
    act(() => socket.__emitServerEvent('admin:update-info', info({ checkedAt: 1, throttledForMs: 42_300 })));
    expect(screen.getByTestId('admin-update-throttled').textContent).toBe('Checked recently. Try again in 43 s.');
    expect(btn.disabled).toBe(false);
  });

  it('clears the throttle message on the next real result or click', () => {
    const socket = makeFakeSocket();
    render(<AdminTab socket={socket} callsign="ADMIN" />);
    act(() => socket.__emitServerEvent('admin:update-info', info({ checkedAt: 1, throttledForMs: 5_000 })));
    expect(screen.getByTestId('admin-update-throttled')).toBeTruthy();
    fireEvent.click(screen.getByTestId('admin-update-check-now'));
    expect(screen.queryByTestId('admin-update-throttled')).toBeNull();
    act(() => socket.__emitServerEvent('admin:update-info', info({ checkedAt: 2 })));
    expect(screen.queryByTestId('admin-update-throttled')).toBeNull();
  });
});
