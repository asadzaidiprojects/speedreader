import { describe, expect, it } from 'vitest';
import { WPM } from '../../src/reader';
import { bookKey, loadPosition, loadWpm, savePosition, saveWpm } from '../../src/storage';

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => {
      map.clear();
    },
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => {
      map.delete(k);
    },
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

function brokenStorage(): Storage {
  const fail = () => {
    throw new DOMException('denied', 'SecurityError');
  };
  return { length: 0, clear: fail, getItem: fail, key: fail, removeItem: fail, setItem: fail };
}

describe('storage', () => {
  it('remembers the position in each book separately', () => {
    const s = memoryStorage();
    savePosition(bookKey('a.epub', 100), 42, s);
    savePosition(bookKey('b.epub', 100), 7, s);
    expect(loadPosition(bookKey('a.epub', 100), s)).toBe(42);
    expect(loadPosition(bookKey('b.epub', 100), s)).toBe(7);
  });

  it('treats a different edition (word count) as a different book', () => {
    const s = memoryStorage();
    savePosition(bookKey('a.epub', 100), 42, s);
    expect(loadPosition(bookKey('a.epub', 101), s)).toBe(0);
  });

  it('starts at the beginning when nothing, or nonsense, is stored', () => {
    const s = memoryStorage();
    expect(loadPosition('x', s)).toBe(0);
    s.setItem('speedreader:position:x', 'banana');
    expect(loadPosition('x', s)).toBe(0);
    s.setItem('speedreader:position:x', '-3');
    expect(loadPosition('x', s)).toBe(0);
  });

  it('remembers the speed, kept within range', () => {
    const s = memoryStorage();
    expect(loadWpm(s)).toBe(WPM.initial);
    saveWpm(450, s);
    expect(loadWpm(s)).toBe(450);
    s.setItem('speedreader:wpm', '99999');
    expect(loadWpm(s)).toBe(WPM.max);
  });

  it('keeps working when storage is unavailable', () => {
    const s = brokenStorage();
    expect(() => {
      savePosition('x', 5, s);
      saveWpm(500, s);
    }).not.toThrow();
    expect(loadPosition('x', s)).toBe(0);
    expect(loadWpm(s)).toBe(WPM.initial);
  });
});
