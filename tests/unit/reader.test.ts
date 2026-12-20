import { describe, expect, it } from 'vitest';
import type { Book } from '../../src/book';
import {
  WPM,
  clampIndex,
  clampWpm,
  contextAround,
  delayMs,
  graphemes,
  nextChapter,
  nextSentence,
  pivotIndex,
  previousChapter,
  previousSentence,
  splitAtPivot,
  timeLeft,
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

describe('timeLeft', () => {
  it.each([
    [0, 'Under a minute left'],
    [100, 'Under a minute left'],
    [3000, '10 min left'],
    [18000, '1h 00m left'],
    [300_000, '16h 40m left'],
  ])('%i words at 300 wpm: %s', (words, expected) => {
    expect(timeLeft(words, 300)).toBe(expected);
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
