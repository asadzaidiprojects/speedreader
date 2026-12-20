// The reading rules: how a book becomes a stream of words, where the eye lands
// on each one, how long each stays on screen, and how to move around.

import type { Book } from './book';

export interface Word {
  text: string;
  chapter: number;
  /** The last word of a paragraph: shown a little longer. */
  paragraphEnd: boolean;
}

export interface Words {
  words: Word[];
  /** The index of each chapter's first word. */
  chapterStarts: number[];
}

export const WPM = { min: 100, max: 1000, step: 25, initial: 300 } as const;

export function toWords(book: Book): Words {
  const words: Word[] = [];
  const chapterStarts: number[] = [];
  book.chapters.forEach((chapter, index) => {
    chapterStarts.push(words.length);
    for (const paragraph of chapter.paragraphs) {
      const parts = paragraph.split(' ').filter(Boolean);
      parts.forEach((text, i) => words.push({ text, chapter: index, paragraphEnd: i === parts.length - 1 }));
    }
  });
  return { words, chapterStarts };
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** The characters as a reader sees them: an accent stays with its letter. */
export function graphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), (g) => g.segment);
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/**
 * The optimal recognition point: the character the eye should fix on, a little
 * left of centre. Punctuation either side (quotes, brackets, commas) doesn't count.
 */
export function pivotIndex(word: string): number {
  const chars = graphemes(word);
  let start = 0;
  while (start < chars.length && !LETTER_OR_DIGIT.test(chars[start] ?? '')) start++;
  let end = chars.length;
  while (end > start && !LETTER_OR_DIGIT.test(chars[end - 1] ?? '')) end--;
  const length = end - start;
  const offset = length <= 1 ? 0 : length <= 5 ? 1 : length <= 9 ? 2 : length <= 13 ? 3 : 4;
  return Math.max(0, Math.min(start + offset, chars.length - 1));
}

export function splitAtPivot(word: string): { before: string; pivot: string; after: string } {
  const chars = graphemes(word);
  const p = pivotIndex(word);
  return { before: chars.slice(0, p).join(''), pivot: chars[p] ?? '', after: chars.slice(p + 1).join('') };
}

const SENTENCE_END = /[.!?…]["'”’)\]]*$/;
const CLAUSE_END = /[,;:—–]["'”’)\]]*$/;

/** How long a word stays on screen. Pauses are longer where you'd pause reading aloud. */
export function delayMs(word: Word, wpm: number): number {
  let ms = 60_000 / wpm;
  if (word.paragraphEnd) ms *= 2.5;
  else if (SENTENCE_END.test(word.text)) ms *= 2.2;
  else if (CLAUSE_END.test(word.text)) ms *= 1.5;
  if (graphemes(word.text).length > 8) ms *= 1.2;
  return ms;
}

function endsSentence(word: Word | undefined): boolean {
  return word !== undefined && (word.paragraphEnd || SENTENCE_END.test(word.text));
}

/** The start of the sentence containing `i`, or of the one before if `i` already starts one. */
export function previousSentence(words: readonly Word[], i: number): number {
  let k = Math.min(i, words.length - 1);
  const startOf = (from: number) => {
    let s = from;
    while (s > 0 && !endsSentence(words[s - 1])) s--;
    return s;
  };
  const start = startOf(k);
  if (start < k) return start;
  k = Math.max(0, start - 1);
  return startOf(k);
}

/** The start of the next sentence (or the last word, if there isn't one). */
export function nextSentence(words: readonly Word[], i: number): number {
  for (let k = i + 1; k < words.length; k++) {
    if (endsSentence(words[k - 1])) return k;
  }
  return Math.max(0, words.length - 1);
}

/** The start of this chapter, or of the previous one if already at the start. */
export function previousChapter(chapterStarts: readonly number[], i: number): number {
  for (let c = chapterStarts.length - 1; c >= 0; c--) {
    const start = chapterStarts[c] ?? 0;
    if (start < i) return start;
  }
  return 0;
}

export function nextChapter(chapterStarts: readonly number[], i: number, wordCount: number): number {
  return chapterStarts.find((start) => start > i) ?? Math.max(0, wordCount - 1);
}

export function clampWpm(wpm: number): number {
  if (!Number.isFinite(wpm)) return WPM.initial;
  return Math.min(WPM.max, Math.max(WPM.min, Math.round(wpm / WPM.step) * WPM.step));
}

export function clampIndex(i: number, wordCount: number): number {
  if (!Number.isFinite(i)) return 0;
  return Math.min(Math.max(0, wordCount - 1), Math.max(0, Math.round(i)));
}

/** "2h 05m left", "12 min left", "Under a minute left" */
export function timeLeft(wordsLeft: number, wpm: number): string {
  const minutes = Math.round(wordsLeft / wpm);
  if (minutes < 1) return 'Under a minute left';
  if (minutes < 60) return `${String(minutes)} min left`;
  return `${String(Math.floor(minutes / 60))}h ${String(minutes % 60).padStart(2, '0')}m left`;
}

/** The words around `i`, for showing where you are when paused. */
export function contextAround(
  words: readonly Word[],
  i: number,
  radius = 25,
): { before: string; current: string; after: string; cutStart: boolean; cutEnd: boolean } {
  const join = (list: readonly Word[]) =>
    list.map((w, k) => w.text + (w.paragraphEnd && k < list.length - 1 ? ' ¶' : '')).join(' ');
  const from = Math.max(0, i - radius);
  const to = Math.min(words.length, i + radius + 1);
  const current = words[i];
  return {
    before: join(words.slice(from, i)) + (current && i > from && words[i - 1]?.paragraphEnd ? ' ¶' : ''),
    current: current?.text ?? '',
    after: (current?.paragraphEnd && i + 1 < to ? '¶ ' : '') + join(words.slice(i + 1, to)),
    cutStart: from > 0,
    cutEnd: to < words.length,
  };
}
