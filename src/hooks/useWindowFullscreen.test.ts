import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useWindowFullscreen } from './useWindowFullscreen';

afterEach(() => {
  delete (window as any).electron;
});

function stubElectron(initial: boolean) {
  let listener: ((v: boolean) => void) | null = null;
  const unsubscribe = vi.fn();
  (window as any).electron = {
    toggleFullscreen: vi.fn(),
    isFullscreen: vi.fn().mockResolvedValue(initial),
    onFullscreenChange: vi.fn((cb: (v: boolean) => void) => {
      listener = cb;
      return unsubscribe;
    }),
  };
  return { api: (window as any).electron, emit: (v: boolean) => listener?.(v), unsubscribe };
}

describe('useWindowFullscreen', () => {
  it('is unavailable in a plain browser', () => {
    const { result } = renderHook(() => useWindowFullscreen());
    expect(result.current.available).toBe(false);
    expect(result.current.isFullscreen).toBe(false);
    expect(() => result.current.toggle()).not.toThrow();
  });

  it('reads the initial state from the main process', async () => {
    stubElectron(true);
    const { result } = renderHook(() => useWindowFullscreen());
    expect(result.current.available).toBe(true);
    await waitFor(() => expect(result.current.isFullscreen).toBe(true));
  });

  it('follows pushed changes (F11, Esc, or the button) and toggles via IPC', async () => {
    const { api, emit } = stubElectron(false);
    const { result } = renderHook(() => useWindowFullscreen());
    await waitFor(() => expect(api.isFullscreen).toHaveBeenCalled());

    act(() => emit(true));
    expect(result.current.isFullscreen).toBe(true);
    act(() => emit(false));
    expect(result.current.isFullscreen).toBe(false);

    act(() => result.current.toggle());
    expect(api.toggleFullscreen).toHaveBeenCalledTimes(1);
  });

  it('unsubscribes on unmount', () => {
    const { unsubscribe } = stubElectron(false);
    const { unmount } = renderHook(() => useWindowFullscreen());
    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
