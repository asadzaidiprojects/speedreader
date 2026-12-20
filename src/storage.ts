// Where you are in each book, and your reading speed, kept in localStorage.
// Storage can be unavailable (private browsing, full disk): reading still works,
// it just won't be remembered.

import { WPM, clampWpm } from './reader';

const PREFIX = 'speedreader:';

export function bookKey(fileName: string, wordCount: number): string {
  return `${fileName}:${String(wordCount)}`;
}

export function loadPosition(key: string, storage: Storage = localStorage): number {
  const value = Number(read(storage, `${PREFIX}position:${key}`));
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

export function savePosition(key: string, index: number, storage: Storage = localStorage): void {
  write(storage, `${PREFIX}position:${key}`, String(index));
}

export function loadWpm(storage: Storage = localStorage): number {
  const stored = read(storage, `${PREFIX}wpm`);
  return stored === null ? WPM.initial : clampWpm(Number(stored));
}

export function saveWpm(wpm: number, storage: Storage = localStorage): void {
  write(storage, `${PREFIX}wpm`, String(clampWpm(wpm)));
}

function read(storage: Storage, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function write(storage: Storage, key: string, value: string): void {
  try {
    storage.setItem(key, value);
  } catch {
    // Not remembered; nothing else to do.
  }
}
