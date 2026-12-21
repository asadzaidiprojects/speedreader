import { describe, expect, it } from 'vitest';
import type { Book } from '../../src/book';
import {
  WPM,
  chapterProgress,
  clampIndex,
  clampWpm,
  contextAround,
  cumulativeFactors,
  delayMs,
  formatDuration,
  indexAtFraction,
  msBetween,
  graphemes,
  nextChapter,
  nextSentence,
  pauseFactor,
  pivotIndex,
  previousChapter,
  previousSentence,
  splitAtPivot,
  toWords,
  type Word,
} from '../../src/reader';

const book: Book = {
  title: 'T',
  chapters: [
    { title: 'One', paragraphs: ['It was dark. The end', 'Next  para'] },
    { title: 'Two', paragraphs: ['Hello there! Who are you?'] },
  ],
};

describe('toWords', () => {
  it('flattens chapters into words, marking paragraph ends and chapter starts', () => {
    const { words, chapterStarts } = toWords(book);
    expect(words.map((w) => w.text)).toEqual([
      'It',
      'was',
      'dark.',
      'The',
      'end',
      'Next',
      'para',
      'Hello',
      'there!',
      'Who',
      'are',
      'you?',
    ]);
    expect(words.filter((w) => w.paragraphEnd).map((w) => w.text)).toEqual(['end', 'para', 'you?']);
    expect(chapterStarts).toEqual([0, 7]);
    expect(words[7]?.chapter).toBe(1);
  });
});

describe('pivotIndex', () => {
  it.each([
    ['a', 0],
    ['to', 1],
    ['hello', 1],
    ['reading', 2],
    ['wonderful', 2],
    ['remarkable', 3],
    ['extraordinarily', 4],
    // Punctuation either side doesn't count.
    ['“Curiouser', 3],
    ['(hello)', 2],
    ['dark.', 1],
    ['…', 0],
    ['', 0],
  ])('%s → %i', (word, expected) => {
    expect(pivotIndex(word)).toBe(expected);
  });
});

describe('splitAtPivot', () => {
  it('splits around the pivot letter', () => {
    expect(splitAtPivot('reading')).toEqual({ before: 're', pivot: 'a', after: 'ding' });
  });

  it('keeps an accent with its letter, however it is written', () => {
    const decomposed = 'cafe\u0301s'; // "cafés" with a combining accent
    expect(graphemes(decomposed)).toHaveLength(5);
    expect(splitAtPivot(decomposed)).toEqual({ before: 'c', pivot: 'a', after: 'fe\u0301s' });
    expect(splitAtPivot('Größe')).toEqual({ before: 'G', pivot: 'r', after: 'öße' });
  });

  it('keeps emoji whole', () => {
    const { before, pivot, after } = splitAtPivot('hi👍🏽');
    expect(before + pivot + after).toBe('hi👍🏽');
    expect(graphemes(after).length + graphemes(pivot).length + graphemes(before).length).toBe(3);
  });
});

describe('delayMs', () => {
  const word = (text: string, paragraphEnd = false): Word => ({ text, chapter: 0, paragraphEnd });

  it('shows a plain word for 60 / wpm seconds', () => {
    expect(delayMs(word('cat'), 300)).toBe(200);
    expect(delayMs(word('cat'), 600)).toBe(100);
  });

  it('pauses longer at punctuation and paragraph ends', () => {
    const plain = delayMs(word('cat'), 300);
    expect(delayMs(word('cat,'), 300)).toBeCloseTo(plain * 1.5);
    expect(delayMs(word('cat.'), 300)).toBeCloseTo(plain * 2.2);
    expect(delayMs(word('cat?”'), 300)).toBeCloseTo(plain * 2.2);
    expect(delayMs(word('cat', true), 300)).toBeCloseTo(plain * 2.5);
  });

  it('gives long words a little longer', () => {
    expect(delayMs(word('extraordinary'), 300)).toBeCloseTo(240);
  });
});

describe('sentence navigation', () => {
  const { words } = toWords(book);
  // It was dark. | The end ¶ | Next para ¶ | Hello there! | Who are you? ¶
  it('goes back to the start of the current sentence', () => {
    expect(previousSentence(words, 4)).toBe(3);
    expect(previousSentence(words, 1)).toBe(0);
  });

  it('goes to the previous sentence when already at a start', () => {
    expect(previousSentence(words, 3)).toBe(0);
    expect(previousSentence(words, 5)).toBe(3);
    expect(previousSentence(words, 0)).toBe(0);
  });

  it('goes forward to the next sentence', () => {
    expect(nextSentence(words, 0)).toBe(3);
    expect(nextSentence(words, 3)).toBe(5);
    expect(nextSentence(words, 7)).toBe(9);
  });

  it('stops at the last word', () => {
    expect(nextSentence(words, 10)).toBe(11);
    expect(nextSentence(words, 11)).toBe(11);
    expect(nextSentence([], 0)).toBe(0);
  });
});

describe('chapter navigation', () => {
  const starts = [0, 100, 250];
  it('goes back to the start of this chapter, then the one before', () => {
    expect(previousChapter(starts, 120)).toBe(100);
    expect(previousChapter(starts, 100)).toBe(0);
    expect(previousChapter(starts, 0)).toBe(0);
  });

  it('goes forward to the next chapter, or the end', () => {
    expect(nextChapter(starts, 0, 300)).toBe(100);
    expect(nextChapter(starts, 100, 300)).toBe(250);
    expect(nextChapter(starts, 260, 300)).toBe(299);
  });
});

describe('indexAtFraction', () => {
  // A chapter of 10 words: indices 100–109.
  it.each([
    [0, 100],
    [0.05, 100],
    [0.1, 101],
    [0.5, 105],
    [0.999, 109],
    [1, 109],
    [-0.3, 100],
    [1.7, 109],
    [Number.NaN, 100],
  ])('%s of the way along → word %i', (x, expected) => {
    expect(indexAtFraction(100, 110, x)).toBe(expected);
  });

  it('agrees with chapterProgress: the word it picks shows at least that far along', () => {
    const { words, chapterStarts } = toWords(book);
    for (const x of [0, 0.2, 0.5, 0.8, 0.99]) {
      const i = indexAtFraction(7, 12, x);
      expect(chapterProgress(words, chapterStarts, i)?.fraction).toBeGreaterThan(x);
    }
  });

  it('copes with a one-word chapter', () => {
    expect(indexAtFraction(4, 5, 0.9)).toBe(4);
  });
});

describe('clampWpm', () => {
  it.each([
    [300, 300],
    [310, 300],
    [313, 325],
    [5, WPM.min],
    [5000, WPM.max],
    [Number.NaN, WPM.initial],
  ])('%s → %s', (input, expected) => {
    expect(clampWpm(input)).toBe(expected);
  });
});

describe('clampIndex', () => {
  it('keeps a position inside the book', () => {
    expect(clampIndex(-5, 10)).toBe(0);
    expect(clampIndex(4.6, 10)).toBe(5);
    expect(clampIndex(99, 10)).toBe(9);
    expect(clampIndex(Number.NaN, 10)).toBe(0);
    expect(clampIndex(3, 0)).toBe(0);
  });
});

describe('formatDuration', () => {
  it.each([
    [0, '<1 min'],
    [29_000, '<1 min'],
    [30_000, '1 min'],
    [12 * 60_000, '12 min'],
    [60 * 60_000, '1h 00m'],
    [(16 * 60 + 40) * 60_000, '16h 40m'],
  ])('%i ms is %s', (ms, expected) => {
    expect(formatDuration(ms)).toBe(expected);
  });
});

describe('reading time', () => {
  const { words } = toWords(book);
  const totals = cumulativeFactors(words);

  it('has a running total with one more entry than there are words', () => {
    expect(totals).toHaveLength(words.length + 1);
    expect(totals[0]).toBe(0);
  });

  it.each([300, 725])('matches the sum of each word’s display time at %i wpm', (wpm) => {
    for (const [from, to] of [
      [0, words.length],
      [3, 7],
      [5, 6],
      [11, 12],
    ] as const) {
      const expected = words.slice(from, to).reduce((ms, w) => ms + delayMs(w, wpm), 0);
      expect(msBetween(totals, from, to, wpm)).toBeCloseTo(expected, 6);
    }
  });

  it('is zero for an empty stretch, and never negative', () => {
    expect(msBetween(totals, 4, 4, 300)).toBe(0);
    expect(msBetween(totals, 6, 2, 300)).toBe(0);
  });

  it('makes delayMs exactly 60000 / wpm × pauseFactor', () => {
    for (const w of words) expect(delayMs(w, 400)).toBeCloseTo(150 * pauseFactor(w), 9);
  });
});

describe('chapterProgress', () => {
  const { words, chapterStarts } = toWords(book); // chapter One: words 0–6, Two: 7–11

  it('counts the current word, reaching 1 on a chapter’s last word', () => {
    expect(chapterProgress(words, chapterStarts, 0)).toEqual({ chapter: 0, start: 0, end: 7, fraction: 1 / 7 });
    expect(chapterProgress(words, chapterStarts, 6)?.fraction).toBe(1);
    expect(chapterProgress(words, chapterStarts, 7)).toEqual({ chapter: 1, start: 7, end: 12, fraction: 1 / 5 });
    expect(chapterProgress(words, chapterStarts, 11)?.fraction).toBe(1);
  });

  it('copes with empty and one-word chapters', () => {
    const odd = toWords({
      title: 'T',
      chapters: [
        { title: 'Empty', paragraphs: [] },
        { title: 'One word', paragraphs: ['Hi.'] },
        { title: 'Rest', paragraphs: ['a b c'] },
      ],
    });
    expect(odd.chapterStarts).toEqual([0, 0, 1]);
    expect(chapterProgress(odd.words, odd.chapterStarts, 0)).toEqual({ chapter: 1, start: 0, end: 1, fraction: 1 });
    expect(chapterProgress(odd.words, odd.chapterStarts, 2)).toEqual({ chapter: 2, start: 1, end: 4, fraction: 2 / 3 });
  });

  it('is null outside the book', () => {
    expect(chapterProgress(words, chapterStarts, 99)).toBeNull();
  });
});

describe('contextAround', () => {
  const { words } = toWords(book);
  it('gives the words either side, with paragraph marks', () => {
    expect(contextAround(words, 5, 2)).toEqual({
      before: 'The end ¶',
      current: 'Next',
      after: 'para ¶ Hello',
      cutStart: true,
      cutEnd: true,
    });
  });

  it('says when it reaches the start or end of the book', () => {
    const c = contextAround(words, 0, 50);
    expect(c.before).toBe('');
    expect(c.cutStart).toBe(false);
    expect(c.cutEnd).toBe(false);
    expect(contextAround(words, 11, 1).after).toBe('');
  });
});
