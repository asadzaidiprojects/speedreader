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

/**
 * How much longer than a plain word this one stays on screen: longer where
 * you'd pause reading aloud, and a little longer for long words.
 */
export function pauseFactor(word: Word): number {
  let factor = 1;
  if (word.paragraphEnd) factor = 2.5;
  else if (SENTENCE_END.test(word.text)) factor = 2.2;
  else if (CLAUSE_END.test(word.text)) factor = 1.5;
  // A string of 8 UTF-16 units or fewer can't be more than 8 characters: skip segmenting it.
  if (word.text.length > 8 && graphemes(word.text).length > 8) factor *= 1.2;
  return factor;
}

/** How long a word stays on screen. */
export function delayMs(word: Word, wpm: number): number {
  return (60_000 / wpm) * pauseFactor(word);
}

/**
 * Running totals of pauseFactor: entry k is the total for words 0…k-1, so it
 * has one more entry than there are words. Reading time for any stretch is then
 * a subtraction, at any speed.
 */
export function cumulativeFactors(words: readonly Word[]): Float64Array<ArrayBuffer> {
  const totals = new Float64Array(words.length + 1);
  words.forEach((word, k) => {
    totals[k + 1] = (totals[k] ?? 0) + pauseFactor(word);
  });
  return totals;
}

/** Reading time from word `from` (included) up to word `to` (not included). */
export function msBetween(totals: Float64Array, from: number, to: number, wpm: number): number {
  return Math.max(0, (totals[to] ?? 0) - (totals[from] ?? 0)) * (60_000 / wpm);
}

export interface ChapterProgress {
  chapter: number;
  /** The chapter's first word. */
  start: number;
  /** One past the chapter's last word. */
  end: number;
  /** How far through the chapter: 1 on its last word. */
  fraction: number;
}

export function chapterProgress(
  words: readonly Word[],
  chapterStarts: readonly number[],
  i: number,
): ChapterProgress | null {
  const word = words[i];
  if (!word) return null;
  const start = chapterStarts[word.chapter] ?? 0;
  // Empty chapters share their start with the next one, so look for the next start beyond this one.
  const end = chapterStarts.slice(word.chapter + 1).find((s) => s > start) ?? words.length;
  return { chapter: word.chapter, start, end, fraction: (i - start + 1) / (end - start) };
}

export function endsSentence(word: Word | undefined): boolean {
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

/** The word at fraction `x` (0–1) of the way along a chapter's bar. */
export function indexAtFraction(start: number, end: number, x: number): number {
  const length = Math.max(1, end - start);
  const offset = Math.floor((Number.isFinite(x) ? x : 0) * length);
  return start + Math.min(length - 1, Math.max(0, offset));
}

export function clampWpm(wpm: number): number {
  if (!Number.isFinite(wpm)) return WPM.initial;
  return Math.min(WPM.max, Math.max(WPM.min, Math.round(wpm / WPM.step) * WPM.step));
}

export function clampIndex(i: number, wordCount: number): number {
  if (!Number.isFinite(i)) return 0;
  return Math.min(Math.max(0, wordCount - 1), Math.max(0, Math.round(i)));
}

/** "<1 min", "12 min", "2h 05m" */
export function formatDuration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return '<1 min';
  if (minutes < 60) return `${String(minutes)} min`;
  return `${String(Math.floor(minutes / 60))}h ${String(minutes % 60).padStart(2, '0')}m`;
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
