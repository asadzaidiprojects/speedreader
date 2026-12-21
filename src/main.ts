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
  indexAtFraction,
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
  chapterLine: byId('chapter-line', HTMLParagraphElement),
  back: byId('back', HTMLButtonElement),
  play: byId('play', HTMLButtonElement),
  forward: byId('forward', HTMLButtonElement),
  wpm: byId('wpm', HTMLInputElement),
  wpmLabel: byId('wpm-label', HTMLOutputElement),
  position: byId('position', HTMLSpanElement),
};

const [before, pivot, after] = [...ui.word.children] as [HTMLElement, HTMLElement, HTMLElement];
const [chapterTitle, chapterTime] = [...ui.chapterLine.children] as [HTMLElement, HTMLElement];
ui.chapterLine.replaceChildren(chapterTitle, chapterTime); // drop the HTML's whitespace between them

let words: Word[] = [];
let chapterStarts: number[] = [];
let chapterTitles: string[] = [];
/** What the bar is labelled with: the chapter's title, or the book's if it has one chapter. */
let barTitles: string[] = [];
let totals = new Float64Array(1);
let index = 0;
let shownChapter = -1;
let chapterPercent = -1;
let key: string | null = null;
let playing = false;
let timer: number | undefined;

// ---------- Display ----------

/**
 * Shows the current word and where you are. While playing (`settled` false),
 * the text below only changes at the end of a sentence, when you're already
 * pausing, so nothing pulls your eye mid-sentence.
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

/**
 * The chapter bar in the footer, the chapter title and time left above it,
 * and the book's progress as text. Nothing here is animated: the bar creeps
 * by under a pixel a word, and text changes only when its value does.
 */
function showProgress(updateText: boolean): void {
  const chapter = chapterProgress(words, chapterStarts, index);
  if (!chapter) return;
  const title = barTitles[chapter.chapter] ?? '';
  const newChapter = chapter.chapter !== shownChapter;
  if (newChapter) {
    shownChapter = chapter.chapter;
    ui.chapters.value = String(chapter.chapter);
    chapterTitle.textContent = title;
  }

  ui.bar.style.transform = `scaleX(${String(chapter.fraction)})`;
  const percent = Math.floor(chapter.fraction * 100);
  if (percent !== chapterPercent) {
    chapterPercent = percent;
    ui.progress.setAttribute('aria-valuenow', String(percent));
  }

  if (!updateText && !newChapter) return;
  const speed = wpm();
  const left = `${formatDuration(msBetween(totals, index, chapter.end, speed))} left`;
  if (chapterTime.textContent !== left) chapterTime.textContent = left;
  ui.progress.setAttribute('aria-valuetext', `${title}, ${String(percent)}%, ${left}`);

  // With one chapter the bar already is the whole book.
  const bookFraction = words.length > 1 ? index / (words.length - 1) : 0;
  const book =
    chapterStarts.length > 1
      ? `${String(Math.round(bookFraction * 100))}% of book · ${formatDuration(msBetween(totals, index, words.length, speed))} left`
      : '';
  if (ui.position.textContent !== book) ui.position.textContent = book;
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
  // With one chapter, the bar is the whole book: label it with the book's title.
  const bookTitle = book.title || file.name.replace(/\.[^.]+$/, '');
  barTitles = book.chapters.length > 1 ? chapterTitles : [bookTitle];
  totals = cumulativeFactors(words);
  shownChapter = chapterPercent = -1;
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
  ui.message.hidden = true;
  ui.stage.hidden = false;
  show();
  ui.play.focus();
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
// Click, tap or drag the bar to move within the chapter.
let drag: { start: number; end: number; left: number; width: number } | null = null;

function dragTo(e: PointerEvent): void {
  if (!drag) return;
  index = indexAtFraction(drag.start, drag.end, (e.clientX - drag.left) / drag.width);
  show();
}

ui.progress.addEventListener('pointerdown', (e) => {
  const chapter = chapterProgress(words, chapterStarts, index);
  if (!chapter || e.button !== 0) return;
  pause();
  const rect = ui.progress.getBoundingClientRect(); // read once, not on every move
  drag = { start: chapter.start, end: chapter.end, left: rect.left, width: rect.width };
  ui.progress.setPointerCapture(e.pointerId);
  dragTo(e);
});
ui.progress.addEventListener('pointermove', dragTo);
for (const type of ['pointerup', 'pointercancel'] as const) {
  ui.progress.addEventListener(type, () => {
    if (!drag) return;
    drag = null;
    save();
  });
}

// The usual slider keys, within the chapter. Anything else (space) falls through.
ui.progress.addEventListener('keydown', (e) => {
  const chapter = chapterProgress(words, chapterStarts, index);
  if (!chapter || e.metaKey || e.ctrlKey || e.altKey) return;
  const tenth = Math.max(1, Math.round((chapter.end - chapter.start) / 10));
  const inChapter = (i: number) => Math.min(chapter.end - 1, Math.max(chapter.start, i));
  const targets: Record<string, () => number> = {
    ArrowLeft: () => previousSentence(words, index),
    ArrowDown: () => previousSentence(words, index),
    ArrowRight: () => nextSentence(words, index),
    ArrowUp: () => nextSentence(words, index),
    Home: () => chapter.start,
    End: () => chapter.end - 1,
    PageUp: () => inChapter(index - tenth),
    PageDown: () => inChapter(index + tenth),
  };
  const target = targets[e.key];
  if (!target) return;
  e.preventDefault();
  e.stopPropagation();
  seek(target());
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
