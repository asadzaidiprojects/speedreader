# Speedreader

Read a book one word at a time. Every word appears in the same spot, with the letter your
eye should land on in red, so your eyes never have to move.

**Live:** https://asadzaidiprojects.github.io/speedreader/

Open an EPUB or a plain text file from your own computer or phone. The book never leaves
your device: the page makes no network requests at all.

| Do this                    | It does                                                            |
| -------------------------- | ------------------------------------------------------------------ |
| **Open book…** or drop one | Opens an `.epub` or `.txt` file                                    |
| **Play** / tap the word    | Starts and stops                                                   |
| **Back** / **Forward**     | Moves a sentence at a time                                         |
| Chapter list               | Jumps to a chapter                                                 |
| Chapter bar                | Click, tap or drag to move within the chapter                      |
| Speed slider               | 100–1000 words per minute                                          |
| While paused               | Shows the text around the current word, so you can find your place |

On a computer: **space** plays and pauses, **← / →** move a sentence, **↑ / ↓** change the
speed, **[ / ]** move a chapter. With the chapter bar focused, **Home / End** go to the start or
end of the chapter and **Page Up / Page Down** move a tenth of it.

**Seeing your progress** works like an audiobook player. Everything is in the footer, away from the word, and none of it changes when you press play:

- **The grey bar** is the current chapter. It creeps forward by under a pixel a word, so you never see it move while reading, only that it has. It starts again at each chapter.
- **Above it:** the chapter's title, and how long is left in it ("5 min left"). The time only changes when the minute does.
- **Beside the speed:** the whole book, "21% of book · 3h 41m left".
- **A book with one chapter:** the bar is the whole book, labelled with its title.

It remembers where you are in each book, and your speed, in the browser's local storage.

## How it works

- **Where the eye lands:** each word is split around its _optimal recognition point_, a
  little left of centre (the 2nd letter of a 5-letter word, the 3rd of a 9-letter one).
  Quotes and punctuation don't count. That letter sits on a fixed centre line between the
  tick marks. Words are split into characters with `Intl.Segmenter`, so an accent or an
  emoji is never cut in half.
- **Timing:** a word shows for 60 / wpm seconds: 1.5× at a comma, 2.2× at the end of a
  sentence, 2.5× at the end of a paragraph, and 1.2× more for words over 8 letters.
- **Time left** counts those pauses too, which makes it 11–15% longer than words ÷ speed
  in real books. A running total of each word's pause factor is worked out once when a
  book opens, so the time left over any stretch is one subtraction, at any speed.
- **Reading EPUBs:** an EPUB is a ZIP archive. `src/zip.ts` reads it with the browser's
  own `DecompressionStream`, so there are no dependencies. `src/book.ts` follows the
  package file's reading order and names chapters from the book's contents (an EPUB 3 nav,
  or an EPUB 2 NCX).
- **Only the story is read.** Ebooks are full of things that aren't meant to be read
  aloud, and each of these was found in a real book:
  - A printed contents page ("Strangers 17, The Peddler 24…") or one headed "Contents"
  - Page numbers (`[Pg 12]`, `epub:type="pagebreak"`) and footnote markers
  - Paragraphs that are just a link (contents entries)
  - Bare "CHAPTER 12" headings (the chapter list shows where you are)
  - Project Gutenberg's header and licence, cut at its `*** START` and `*** END` lines
- **Chapters:** when a book's contents links into the middle of a file, the file is split
  there. Text before a file's first contents entry continues the previous chapter. Very
  short sections (a title page, an edition line) join the chapter before them. A contents
  list that points everything at one page is ignored, and each file becomes a chapter
  named by its heading.

```
src/
  main.ts      UI: opening files, playback, controls, keyboard
  reader.ts    Pure reading rules: pivot letter, timing, sentence and chapter navigation
  book.ts      EPUB and text parsing: chapters, titles, cleaning
  zip.ts       Minimal ZIP reader over DecompressionStream
  storage.ts   Position and speed in localStorage
tests/
  unit/        Vitest: reading rules, ZIP, parsing (synthetic and real EPUBs), storage
  e2e/         Playwright: the built app, opening real books
  fixtures/    Public-domain EPUBs from Project Gutenberg
```

## Development

Needs Node 24 and pnpm (`corepack enable`).

```sh
pnpm install
pnpm dev          # http://localhost:5173
pnpm check        # everything CI runs: types, lint, unit, build, end-to-end
```

| Script           | Runs                                                       |
| ---------------- | ---------------------------------------------------------- |
| `pnpm typecheck` | `tsc` (strict) for the app and the tests                   |
| `pnpm lint`      | ESLint (typescript-eslint strict, type-aware) and Prettier |
| `pnpm format`    | Prettier, writing fixes                                    |
| `pnpm test`      | Vitest unit tests                                          |
| `pnpm test:e2e`  | Playwright on the production build                         |
| `pnpm build`     | Type check, then build to `dist/`                          |

The unit tests read three real books (see `tests/fixtures/README.md`) and build small
EPUBs in memory for each awkward structure. They use jsdom for `DOMParser`.

The end-to-end tests run in desktop Chromium, an emulated Pixel 7 and Firefox. Each test
fails on any console error, including a Content Security Policy violation, and one runs axe
for WCAG 2.1 AA.

## Deployment and security

Pushing to `main` runs CI. Only if everything passes does it build and deploy to GitHub
Pages. Pull requests run the same checks.

- **Content Security Policy:** only the app's own files can load, and it can't make network
  requests (`connect-src 'none'`). No inline scripts or styles. It's set in a `<meta>` tag
  at build time because GitHub Pages can't send headers.
- **No `innerHTML`:** all text from books goes in through `textContent`. Book files are
  parsed with `DOMParser`, which doesn't run scripts.
- **Dependencies:** none at runtime. `pnpm audit` runs in CI, and Dependabot updates
  packages and Actions weekly.
- **CI:** CodeQL scans the code and workflows. Every Action is pinned to a commit SHA, and
  workflow tokens are read-only by default.
