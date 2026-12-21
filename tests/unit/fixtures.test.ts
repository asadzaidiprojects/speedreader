// @vitest-environment jsdom
// Real, public-domain EPUBs from Project Gutenberg (see tests/fixtures/README.md).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseEpub, type Book } from '../../src/book';
import { cumulativeFactors, delayMs, msBetween, toWords } from '../../src/reader';

async function load(name: string): Promise<Book> {
  const file = readFileSync(join(import.meta.dirname, '..', 'fixtures', `${name}.epub`));
  return parseEpub(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
}

function allText(book: Book): string {
  return book.chapters.flatMap((c) => c.paragraphs).join('\n');
}

describe.each([
  { name: 'alice', words: [26_000, 27_000] },
  { name: 'frankenstein', words: [74_000, 76_000] },
  { name: 'verwandlung', words: [19_000, 20_000] },
])('$name', ({ name, words }) => {
  it('has all its words', async () => {
    const count = toWords(await load(name)).words.length;
    expect(count).toBeGreaterThan(words[0] ?? 0);
    expect(count).toBeLessThan(words[1] ?? 0);
  });

  it('estimates reading time as the sum of every word’s display time', async () => {
    const { words: all } = toWords(await load(name));
    const totals = cumulativeFactors(all);
    const summed = all.reduce((ms, w) => ms + delayMs(w, 350), 0);
    expect(msBetween(totals, 0, all.length, 350) / summed).toBeCloseTo(1, 9);
    // Pauses make a real book 10–20% longer than words ÷ speed.
    const naive = (all.length / 350) * 60_000;
    expect(summed / naive).toBeGreaterThan(1.1);
    expect(summed / naive).toBeLessThan(1.2);
  });

  it('contains only the book: no licence, contents or page numbers', async () => {
    const text = allText(await load(name));
    expect(text).not.toMatch(/Project Gutenberg/i);
    expect(text).not.toMatch(/\[Pg \d+\]/);
    // No paragraph that is only a number.
    expect(text.split('\n').filter((p) => /^[\d\s.]+$/.test(p))).toEqual([]);
  });
});

describe('Alice’s Adventures in Wonderland (EPUB 2, NCX contents)', () => {
  it('has a title page and twelve chapters, titled from the contents', async () => {
    const book = await load('alice');
    expect(book.title).toBe("Alice's Adventures in Wonderland");
    expect(book.chapters).toHaveLength(13);
    expect(book.chapters[1]?.title).toBe('CHAPTER I. Down the Rabbit-Hole');
    expect(book.chapters[12]?.title).toBe('CHAPTER XII. Alice’s Evidence');
  });

  it('starts and ends where the story does', async () => {
    const book = await load('alice');
    expect(book.chapters[1]?.paragraphs[1]).toMatch(/^Alice was beginning to get very tired/);
    expect(book.chapters.at(-1)?.paragraphs.slice(-2)).toEqual([
      expect.stringMatching(/happy summer days\.$/),
      'THE END',
    ]);
  });
});

describe('Frankenstein (EPUB 3, nav contents)', () => {
  it('has the letters and 24 chapters', async () => {
    const titles = (await load('frankenstein')).chapters.map((c) => c.title);
    expect(titles.slice(1, 5)).toEqual(['Letter 1', 'Letter 2', 'Letter 3', 'Letter 4']);
    expect(titles.filter((t) => /^Chapter \d+$/.test(t))).toHaveLength(24);
    expect(titles).not.toContain('CONTENTS');
  });
});

describe('Die Verwandlung (German, several chapters per file)', () => {
  it('splits sections I–III where the contents points inside a file', async () => {
    const book = await load('verwandlung');
    expect(book.chapters.map((c) => c.title)).toEqual(['DIE VERWANDLUNG', 'I.', 'II.', 'III.']);
    expect(book.chapters[1]?.paragraphs[1]).toMatch(/^Als Gregor Samsa eines Morgens aus unruhigen Träumen erwachte/);
  });

  it('keeps German characters intact', async () => {
    expect(allText(await load('verwandlung'))).toContain('»Abends wird sie entlassen,« sagte Herr Samsa');
  });
});
