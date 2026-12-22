import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useDebouncedSave } from './useDebouncedSave';

function setVisibility(state: DocumentVisibilityState) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  document.dispatchEvent(new Event('visibilitychange'));
}

/** Returns true when the handler asked the browser to prompt. */
function unload(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('useDebouncedSave', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setup(save = vi.fn<(data: string) => Promise<unknown> | void>()) {
    const hook = renderHook(() => useDebouncedSave<string>(save));
    return { save, schedule: hook.result.current, unmount: hook.unmount };
  }

  it('saves only the last value, after the delay', () => {
    const { save, schedule } = setup();
    schedule('a');
    schedule('b');
    expect(save).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(save.mock.calls).toEqual([['b']]);
  });

  it('flushes a waiting save when the tab is hidden, but not when it becomes visible', () => {
    const { save, schedule } = setup();
    schedule('a');
    setVisibility('visible');
    expect(save).not.toHaveBeenCalled();
    setVisibility('hidden');
    expect(save.mock.calls).toEqual([['a']]);
    vi.advanceTimersByTime(300);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('does not prompt when nothing is waiting or in flight', () => {
    const { save } = setup();
    expect(unload()).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });

  it.each(['resolve', 'reject'] as const)(
    'prompts while a save is in flight, and stops after it settles (%s)',
    async (outcome) => {
      let settle!: () => void;
      const promise = new Promise<void>((resolve, reject) => {
        settle = outcome === 'resolve' ? resolve : () => reject(new Error('nope'));
      });
      const { save, schedule } = setup(vi.fn(() => promise));
      schedule('a');

      expect(unload()).toBe(true); // was waiting: flushed now
      expect(save).toHaveBeenCalledWith('a');
      expect(unload()).toBe(true); // still in flight

      await act(async () => settle());
      expect(unload()).toBe(false);
    },
  );

  it('does not prompt when the save had nothing to wait for', () => {
    const { schedule } = setup();
    schedule('a');
    expect(unload()).toBe(false);
  });

  it('drops the waiting save on unmount and stops listening', () => {
    const { save, schedule, unmount } = setup();
    schedule('a');
    unmount();
    setVisibility('hidden');
    unload();
    vi.advanceTimersByTime(300);
    expect(save).not.toHaveBeenCalled();
  });
});
