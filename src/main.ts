// Speedreader: one word at a time, each in the same spot, with the letter your
// eye should land on in red.

import './style.css';
import { BookError, parseEpub, parseText, type Book } from './book';
import {
  WPM,
  clampIndex,
  chapterProgress,
  clampWpm,
  contextAround,
  cumulativeFactors,
  delayMs,
  endsSentence,
  formatDuration,
  msBetween,
  nextChapter,
  nextSentence,
  previousChapter,
  previousSentence,
  splitAtPivot,
  toWords,
  type Word,
} from './reader';
import { bookKey, loadPosition, loadWpm, savePosition, saveWpm } from './storage';
import { ZipError } from './zip';

function byId<T extends HTMLElement>(id: string, type: new () => T): T {
  const el = document.getElementById(id);
  if (!(el instanceof type)) throw new Error(`Missing #${id}`);
  return el;
}

const ui = {
  title: byId('title', HTMLHeadingElement),
  chapters: byId('chapters', HTMLSelectElement),
  file: byId('file', HTMLInputElement),
  message: byId('message', HTMLParagraphElement),
  stage: byId('stage', HTMLDivElement),
  word: byId('word', HTMLButtonElement),
  context: byId('context', HTMLParagraphElement),
  progress: byId('progress', HTMLDivElement),
  bar: byId('bar', HTMLDivElement),
  chapterBar: byId('chapter-bar', HTMLDivElement),
  chapterLine: byId('chapter-line', HTMLParagraphElement),
  back: byId('back', HTMLButtonElement),
  play: byId('play', HTMLButtonElement),
  forward: byId('forward', HTMLButtonElement),
  wpm: byId('wpm', HTMLInputElement),
  wpmLabel: byId('wpm-label', HTMLOutputElement),
  position: byId('position', HTMLSpanElement),
};

const [before, pivot, after] = [...ui.word.children] as [HTMLElement, HTMLElement, HTMLElement];
const [chapterFill] = [...ui.chapterBar.children] as [HTMLElement];
const [chapterTitle, chapterTime] = [...ui.chapterLine.children] as [HTMLElement, HTMLElement];
ui.chapterLine.replaceChildren(chapterTitle, chapterTime); // drop the HTML's whitespace between them

/** Shorter chapters get no chapter bar: it would race across and reset. */
const MIN_TRACKED_CHAPTER_WORDS = 100;
/** How long the chapter line brightens when a new chapter starts. */
const NEW_CHAPTER_MS = 1500;
/** Chapter marks on the book bar closer than this (in % of the book) are left out. */
const MIN_TICK_GAP_PERCENT = 0.25;

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

let words: Word[] = [];
let chapterStarts: number[] = [];
let chapterTitles: string[] = [];
let totals = new Float64Array(1);
let index = 0;
let shownChapter = -1;
let chapterPercent = -1;
let bookPercent = -1;
let newChapterTimer: number | undefined;
let key: string | null = null;
let playing = false;
let timer: number | undefined;

// ---------- Display ----------

/**
 * Shows the current word and where you are. While playing (`settled` false),
 * the text lines only change at the end of a sentence, when you're already
 * pausing, so they don't pull your eye mid-sentence.
 */
function show(settled = true): void {
  const word = words[index];
  if (!word) return;
  const parts = splitAtPivot(word.text);
  before.textContent = parts.before;
  pivot.textContent = parts.pivot;
  after.textContent = parts.after;
  showProgress(settled || endsSentence(word));
  showContext();
}

function showProgress(updateText: boolean): void {
  const word = words[index];
  const chapter = chapterProgress(words, chapterStarts, index);
  if (!word || !chapter) return;
  const newChapter = chapter.chapter !== shownChapter;
  if (newChapter) {
    shownChapter = chapter.chapter;
    ui.chapters.value = String(chapter.chapter);
    if (playing) flashNewChapter();
  }

  // The chapter bar, under the word.
  const tracked = chapterStarts.length > 1 && chapter.end - chapter.start >= MIN_TRACKED_CHAPTER_WORDS;
  ui.chapterBar.hidden = chapterStarts.length <= 1;
  ui.chapterBar.classList.toggle('untracked', !tracked);
  if (tracked && (updateText || newChapter || !reducedMotion.matches)) {
    chapterFill.style.transform = `scaleX(${String(chapter.fraction)})`;
  }
  const percentInChapter = Math.floor(chapter.fraction * 100);
  const title = chapterTitles[chapter.chapter] ?? '';
  if (percentInChapter !== chapterPercent || newChapter) {
    chapterPercent = percentInChapter;
    ui.chapterBar.setAttribute('aria-valuenow', String(percentInChapter));
    ui.chapterBar.setAttribute('aria-valuetext', `${title}, ${String(percentInChapter)}%`);
  }

  // The book bar, at the bottom.
  const fraction = words.length > 1 ? index / (words.length - 1) : 0;
  ui.bar.style.transform = `scaleX(${String(fraction)})`;
  const percent = Math.round(fraction * 100);
  if (percent !== bookPercent) {
    bookPercent = percent;
    ui.progress.setAttribute('aria-valuenow', String(percent));
    ui.progress.setAttribute('aria-valuetext', `${String(percent)}%`);
  }

  if (!updateText && !newChapter) return;
  const speed = wpm();
  ui.chapterLine.hidden = chapterStarts.length <= 1;
  chapterTitle.textContent = title;
  const inChapter = formatDuration(msBetween(totals, index, chapter.end, speed));
  // A non-breaking space: the flex layout would drop a plain leading one.
  chapterTime.textContent = `\u00A0· ${playing ? '' : `${String(percentInChapter)}% · `}${inChapter} left in chapter`;
  ui.position.textContent = `${String(percent)}% · ${formatDuration(msBetween(totals, index, words.length, speed))} left in book`;
}

/** A new chapter has started while reading: the chapter line brightens briefly. */
function flashNewChapter(): void {
  window.clearTimeout(newChapterTimer);
  ui.chapterLine.classList.add('new-chapter');
  newChapterTimer = window.setTimeout(() => {
    ui.chapterLine.classList.remove('new-chapter');
  }, NEW_CHAPTER_MS);
}

/** While paused, the text around the current word, so you can find your place. */
function showContext(): void {
  if (playing || words.length === 0) {
    ui.context.replaceChildren();
    return;
  }
  const c = contextAround(words, index);
  const mark = document.createElement('mark');
  mark.textContent = c.current;
  ui.context.replaceChildren(`${c.cutStart ? '… ' : ''}${c.before} `, mark, ` ${c.after}${c.cutEnd ? ' …' : ''}`);
}

function showMessage(text: string, isError = false): void {
  ui.message.textContent = text;
  ui.message.classList.toggle('error', isError);
  ui.message.hidden = false;
}

// ---------- Playback ----------

function wpm(): number {
  return clampWpm(Number(ui.wpm.value));
}

function tick(): void {
  if (!playing) return;
  show(false);
  const word = words[index];
  if (!word || index >= words.length - 1) {
    pause();
    return;
  }
  timer = window.setTimeout(
    () => {
      index++;
      tick();
    },
    delayMs(word, wpm()),
  );
}

function play(): void {
  if (playing || words.length === 0) return;
  if (index >= words.length - 1) index = 0;
  playing = true;
  document.body.classList.add('playing');
  show(); // the chapter line drops its percentage while playing
  ui.play.textContent = '❚❚ Pause';
  ui.play.setAttribute('aria-pressed', 'true');
  tick();
}

function pause(): void {
  window.clearTimeout(timer);
  const wasPlaying = playing;
  playing = false;
  document.body.classList.remove('playing');
  ui.play.textContent = '▶ Play';
  ui.play.setAttribute('aria-pressed', 'false');
  if (wasPlaying) {
    show();
    save();
  }
}

function toggle(): void {
  if (playing) pause();
  else play();
}

function seek(to: number): void {
  pause();
  index = clampIndex(to, words.length);
  show();
  save();
}

function save(): void {
  if (key) savePosition(key, index);
}

// ---------- Opening books ----------

async function open(file: File): Promise<void> {
  document.body.setAttribute('aria-busy', 'true');
  try {
    await load(file);
  } finally {
    document.body.removeAttribute('aria-busy');
  }
}

async function load(file: File): Promise<void> {
  pause();
  showMessage(`Opening ${file.name}…`);
  let book: Book;
  try {
    book = /\.txt$/i.test(file.name)
      ? parseText(await file.text(), file.name)
      : await parseEpub(await file.arrayBuffer());
  } catch (err) {
    const reason = err instanceof BookError || err instanceof ZipError ? err.message : 'It may not be an EPUB.';
    showMessage(`Couldn't open ${file.name}. ${reason}`, true);
    return;
  }

  ({ words, chapterStarts } = toWords(book));
  chapterTitles = book.chapters.map((chapter, i) => chapter.title || `Part ${String(i + 1)}`);
  totals = cumulativeFactors(words);
  shownChapter = chapterPercent = bookPercent = -1;
  key = bookKey(file.name, words.length);
  index = clampIndex(loadPosition(key), words.length);

  ui.title.textContent = book.title || file.name;
  document.title = `${book.title || file.name} · Speedreader`;
  ui.chapters.replaceChildren(
    ...book.chapters.map((chapter, i) => {
      const option = document.createElement('option');
      option.value = String(i);
      option.textContent = chapterTitles[i] ?? chapter.title;
      return option;
    }),
  );
  for (const control of [ui.chapters, ui.back, ui.play, ui.forward]) control.disabled = false;
  ui.progress.tabIndex = 0;
  ui.progress.replaceChildren(ui.bar, ...chapterTicks());
  ui.message.hidden = true;
  ui.stage.hidden = false;
  show();
  ui.play.focus();
}

/** A mark on the book bar at the start of each chapter after the first. */
function chapterTicks(): HTMLElement[] {
  const ticks: HTMLElement[] = [];
  let last = Number.NEGATIVE_INFINITY;
  for (const start of chapterStarts.slice(1)) {
    const percent = (start / Math.max(1, words.length - 1)) * 100;
    if (percent - last < MIN_TICK_GAP_PERCENT || percent <= 0 || percent >= 100) continue;
    last = percent;
    const tick = document.createElement('span');
    tick.className = 'tick';
    tick.setAttribute('aria-hidden', 'true');
    tick.style.left = `${String(percent)}%`;
    ticks.push(tick);
  }
  return ticks;
}

ui.file.addEventListener('change', () => {
  const file = ui.file.files?.[0];
  if (file) void open(file);
  ui.file.value = ''; // so choosing the same file again still opens it
});

document.addEventListener('dragover', (e) => {
  e.preventDefault();
  document.body.classList.add('dragging');
});
document.addEventListener('dragleave', () => {
  document.body.classList.remove('dragging');
});
document.addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('dragging');
  const file = e.dataTransfer?.files[0];
  if (file) void open(file);
});

// ---------- Controls ----------

ui.wpm.min = String(WPM.min);
ui.wpm.max = String(WPM.max);
ui.wpm.step = String(WPM.step);
ui.wpm.value = String(loadWpm());

function setWpm(value: number): void {
  ui.wpm.value = String(clampWpm(value));
  ui.wpmLabel.textContent = `${ui.wpm.value} wpm`;
  saveWpm(wpm());
  if (words.length) showProgress(true);
}
setWpm(wpm());

ui.wpm.addEventListener('input', () => {
  setWpm(Number(ui.wpm.value));
});
ui.play.addEventListener('click', toggle);
ui.word.addEventListener('click', toggle);
ui.back.addEventListener('click', () => {
  seek(previousSentence(words, index));
});
ui.forward.addEventListener('click', () => {
  seek(nextSentence(words, index));
});
ui.chapters.addEventListener('change', () => {
  seek(chapterStarts[Number(ui.chapters.value)] ?? 0);
});
ui.progress.addEventListener('click', (e) => {
  const rect = ui.progress.getBoundingClientRect();
  seek(((e.clientX - rect.left) / rect.width) * (words.length - 1));
});

document.addEventListener('keydown', (e) => {
  if (words.length === 0 || e.metaKey || e.ctrlKey || e.altKey) return;
  const target = e.target;
  // Leave keys alone in the chapter list and the speed slider.
  if (target instanceof HTMLSelectElement || target instanceof HTMLInputElement) return;
  // A focused button already acts on space and enter.
  if (target instanceof HTMLButtonElement && (e.key === ' ' || e.key === 'Enter')) return;
  const actions: Record<string, () => void> = {
    ' ': toggle,
    ArrowLeft: () => {
      seek(previousSentence(words, index));
    },
    ArrowRight: () => {
      seek(nextSentence(words, index));
    },
    ArrowUp: () => {
      setWpm(wpm() + WPM.step);
    },
    ArrowDown: () => {
      setWpm(wpm() - WPM.step);
    },
    '[': () => {
      seek(previousChapter(chapterStarts, index));
    },
    ']': () => {
      seek(nextChapter(chapterStarts, index, words.length));
    },
  };
  const action = actions[e.key];
  if (!action) return;
  e.preventDefault();
  action();
});

// Save where you are when leaving or switching away (phones rarely fire unload).
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    pause();
    save();
  }
});
