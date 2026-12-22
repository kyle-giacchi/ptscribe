import { describe, expect, it, beforeEach, vi } from 'vitest';
import { safeLocalStorage, MAX_OBJECT_BYTES } from './safeStorage';

describe('safeLocalStorage', () => {
  beforeEach(() => localStorage.clear());

  it('round-trips a string', () => {
    safeLocalStorage.setItem('k', 'hello');
    expect(safeLocalStorage.getItem('k')).toBe('hello');
  });

  it('round-trips a primitive boolean serialized as JSON', () => {
    safeLocalStorage.setItem('flag', JSON.stringify(true));
    expect(safeLocalStorage.getItem('flag')).toBe('true');
  });

  it('rejects oversized JSON object', () => {
    const huge = JSON.stringify({ blob: 'x'.repeat(MAX_OBJECT_BYTES + 100) });
    expect(() => safeLocalStorage.setItem('big', huge)).toThrow();
  });

  it('removes a key', () => {
    safeLocalStorage.setItem('k', 'v');
    safeLocalStorage.removeItem('k');
    expect(safeLocalStorage.getItem('k')).toBeNull();
  });

  it('on a full store, still reads and throws on write instead of dropping it', () => {
    localStorage.setItem('k', 'v');
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    try {
      expect(safeLocalStorage.getItem('k')).toBe('v');
      expect(() => safeLocalStorage.setItem('k', 'new')).toThrow('QuotaExceeded');
    } finally {
      spy.mockRestore();
    }
  });
});
