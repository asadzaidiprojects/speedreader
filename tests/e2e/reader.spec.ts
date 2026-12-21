import AxeBuilder from '@axe-core/playwright';
import { makeEpub } from '../unit/make-epub';
import { expect, test } from './fixtures';

test.describe('opening a book', () => {
  test('opens an EPUB at its first word, with its chapters listed', async ({ reader }) => {
    await expect(reader.message).toContainText('Open an .epub or .txt file');
    await reader.open('alice.epub');
    await expect(reader.title).toHaveText("Alice's Adventures in Wonderland");
    await expect(reader.page).toHaveTitle("Alice's Adventures in Wonderland · Speedreader");
    expect(await reader.currentWord()).toBe('Alice’s');
    await expect(reader.chapters.locator('option')).toHaveCount(13);
    await expect(reader.chapters.locator('option').nth(1)).toHaveText('CHAPTER I. Down the Rabbit-Hole');
    await expect(reader.position).toHaveText(/^0% · 1h \d\dm left in book$/);
    await expect(reader.message).toBeHidden();
  });

  test('opens a plain text file', async ({ reader }) => {
    await reader.openText('notes.txt', 'Hello there.\n\nSecond paragraph.');
    await expect(reader.title).toHaveText('notes');
    expect(await reader.currentWord()).toBe('Hello');
  });

  test("says so when a file can't be read, and keeps working", async ({ reader }) => {
    await reader.openText('broken.epub', 'this is not a zip');
    await expect(reader.message).toHaveText(
      "Couldn't open broken.epub. This isn't an EPUB file (it isn't a ZIP archive).",
    );
    await expect(reader.play).toBeDisabled();
    await reader.open('verwandlung.epub');
    await expect(reader.title).toHaveText('Die Verwandlung');
  });
});

test.describe('reading', () => {
  test('plays word by word, and pausing shows where you are', async ({ reader }) => {
    await reader.open('alice.epub');
    await reader.setSpeed(1000);
    await reader.play.click();
    await expect(reader.play).toHaveText('❚❚ Pause');
    await expect(reader.context).toBeEmpty();
    await expect.poll(() => reader.currentWord()).not.toBe('Alice’s');
    await reader.play.click();
    await expect(reader.play).toHaveText('▶ Play');
    // The word left on screen is the one marked in the surrounding text.
    const word = await reader.currentWord();
    expect(await reader.markedWord()).toBe(word);
    await expect(reader.context).toContainText('Alice’s Adventures in Wonderland');
  });

  test('tapping the word plays and pauses', async ({ reader }) => {
    await reader.open('alice.epub');
    await reader.word.click();
    await expect(reader.play).toHaveText('❚❚ Pause');
    await reader.word.click();
    await expect(reader.play).toHaveText('▶ Play');
  });

  test('the red letter stays in the same spot from word to word', async ({ reader }) => {
    await reader.open('alice.epub');
    const centres = new Set<number>();
    for (let i = 0; i < 6; i++) {
      const box = await reader.pivot.boundingBox();
      if (!box) throw new Error('No pivot letter');
      centres.add(Math.round((box.x + box.width / 2) / 4)); // within a few pixels
      await reader.forward.click();
    }
    const [first] = centres;
    for (const c of centres) expect(Math.abs(c - (first ?? 0))).toBeLessThanOrEqual(2);
    await expect(reader.pivot).toHaveCSS('color', 'rgb(255, 99, 105)');
  });

  test('back and forward move a sentence at a time', async ({ reader }) => {
    await reader.open('alice.epub');
    await reader.chapters.selectOption({ label: 'CHAPTER I. Down the Rabbit-Hole' });
    expect(await reader.currentWord()).toBe('CHAPTER');
    await reader.forward.click(); // "CHAPTER I." ends a sentence
    expect(await reader.currentWord()).toBe('Down');
    await reader.forward.click();
    expect(await reader.currentWord()).toBe('Alice');
    await reader.forward.click();
    expect(await reader.currentWord()).toBe('So');
    await reader.back.click();
    expect(await reader.currentWord()).toBe('Alice');
  });

  test('the chapter list jumps to a chapter, and follows along', async ({ reader }) => {
    await reader.open('verwandlung.epub');
    await reader.chapters.selectOption({ label: 'III.' });
    expect(await reader.currentWord()).toBe('III.');
    await reader.back.click();
    await expect(reader.chapters).toHaveValue('2'); // back into II.
  });

  test('clicking the progress bar jumps there', async ({ reader }) => {
    await reader.open('frankenstein.epub');
    const bar = reader.page.locator('#progress');
    const box = await bar.boundingBox();
    if (!box) throw new Error('No progress bar');
    await bar.click({ position: { x: box.width / 2, y: box.height / 2 } });
    await expect(reader.position).toHaveText(/^(49|50|51)% · /);
    await expect(bar).toHaveAttribute('aria-valuenow', /^(49|50|51)$/);
  });
});

test.describe('progress through the chapter', () => {
  test('shows the chapter, how far through it you are, and the time left in it', async ({ reader }) => {
    await reader.open('alice.epub');
    await reader.chapters.selectOption({ label: 'CHAPTER I. Down the Rabbit-Hole' });
    await expect(reader.chapterLine).toHaveText(/^CHAPTER I\. Down the Rabbit-Hole\s· 0% · \d+ min left in chapter$/);
    await expect(reader.chapterBar).toBeVisible();
    await expect(reader.chapterBar).toHaveAttribute('aria-valuetext', 'CHAPTER I. Down the Rabbit-Hole, 0%');

    // While playing, the percentage goes and the bar moves on.
    await reader.setSpeed(1000);
    await reader.play.click();
    await expect(reader.chapterLine).toHaveText(/^CHAPTER I\. Down the Rabbit-Hole\s· \d+ min left in chapter$/);
    await expect.poll(async () => Number(await reader.chapterBar.getAttribute('aria-valuenow'))).toBeGreaterThan(0);
    await reader.play.click();
    await expect(reader.chapterLine).toHaveText(/\s· [1-9]\d?% · /);
  });

  test('the chapter bar starts again in the next chapter', async ({ reader }) => {
    await reader.open('alice.epub');
    await reader.chapters.selectOption({ label: 'CHAPTER I. Down the Rabbit-Hole' });
    for (let i = 0; i < 15; i++) await reader.forward.click();
    const before = Number(await reader.chapterBar.getAttribute('aria-valuenow'));
    expect(before).toBeGreaterThan(0);
    await reader.chapters.selectOption({ label: 'CHAPTER II. The Pool of Tears' });
    await expect(reader.chapterBar).toHaveAttribute('aria-valuenow', '0');
    await expect(reader.chapterLine).toContainText('CHAPTER II. The Pool of Tears');
  });

  test('the chapter line brightens when a new chapter starts while reading', async ({ reader }) => {
    await reader.open('alice.epub');
    await reader.setSpeed(1000);
    await reader.chapters.selectOption({ label: 'CHAPTER II. The Pool of Tears' });
    await reader.back.click(); // the last sentence of chapter I
    await expect(reader.chapterLine).toContainText('CHAPTER I.');
    await reader.play.click();
    await expect(reader.chapterLine).toHaveClass(/new-chapter/);
    await expect(reader.chapterLine).toContainText('CHAPTER II.');
    await reader.play.click();
  });

  test('marks each chapter on the book bar, and clicking a mark still jumps', async ({ reader }) => {
    await reader.open('verwandlung.epub');
    const ticks = reader.page.locator('#progress .tick');
    await expect(ticks).toHaveCount((await reader.chapters.locator('option').count()) - 1);
    const box = await ticks.last().boundingBox();
    if (!box) throw new Error('No chapter mark');
    await reader.page.mouse.click(box.x + box.width / 2 + 1, box.y + box.height / 2);
    await expect(reader.chapters).toHaveValue('3');
  });

  test('books with one chapter show only the book’s progress', async ({ reader }) => {
    await reader.openText('notes.txt', 'Hello there.\n\nSecond paragraph.');
    await expect(reader.word).toBeVisible();
    await expect(reader.chapterBar).toBeHidden();
    await expect(reader.chapterLine).toBeHidden();
    await expect(reader.position).toHaveText('0% · <1 min left in book');
  });

  test('a long chapter title is cut short rather than spilling off screen', async ({ reader }) => {
    const long = 'A Very Long Chapter Title That Goes On And On Well Past The Edge Of Any Phone Screen';
    const paragraph = 'Words to read here, enough of them to count. '.repeat(30);
    const epub = makeEpub({
      chapters: [
        { href: 'a.xhtml', body: `<p>${paragraph}</p>` },
        { href: 'b.xhtml', body: `<p>${paragraph}</p>` },
      ],
      nav: [
        [long, 'a.xhtml'],
        ['Short', 'b.xhtml'],
      ],
    });
    await reader.page
      .locator('#file')
      .setInputFiles({ name: 'long.epub', mimeType: 'application/epub+zip', buffer: Buffer.from(epub) });
    await reader.loaded();
    await expect(reader.chapterLine).toContainText('min left in chapter');
    const fits = await reader.chapterLine.evaluate((line) => {
      const right = line.getBoundingClientRect().right;
      return [...line.children].every((child) => child.getBoundingClientRect().right <= right + 1);
    });
    expect(fits).toBe(true);
    await expect(reader.page.locator('.chapter-time')).toBeInViewport({ ratio: 1 });
  });
});

test.describe('keyboard', () => {
  test.skip(({ isMobile }) => isMobile, 'Phones have no keyboard');

  test('space plays and pauses, arrows move and change speed, brackets change chapter', async ({ reader }) => {
    await reader.open('alice.epub');
    await reader.setSpeed(300);

    await reader.key('ArrowUp');
    await expect(reader.speedLabel).toHaveText('325 wpm');
    await reader.key('ArrowDown');
    await reader.key('ArrowDown');
    await expect(reader.speedLabel).toHaveText('275 wpm');

    await reader.key(']');
    await expect(reader.chapters).toHaveValue('1');
    expect(await reader.currentWord()).toBe('CHAPTER');
    await reader.key('ArrowRight');
    expect(await reader.currentWord()).toBe('Down');
    await reader.key('ArrowLeft');
    expect(await reader.currentWord()).toBe('CHAPTER');
    await reader.key('[');
    await expect(reader.chapters).toHaveValue('0');

    await reader.key(' ');
    await expect(reader.play).toHaveText('❚❚ Pause');
    await reader.key(' ');
    await expect(reader.play).toHaveText('▶ Play');
  });

  test('space on the focused Play button toggles once, not twice', async ({ reader }) => {
    await reader.open('alice.epub');
    await expect(reader.play).toBeFocused();
    await reader.page.keyboard.press(' ');
    await expect(reader.play).toHaveText('❚❚ Pause');
  });
});

test('remembers your place and speed in each book', async ({ reader, page }) => {
  await reader.open('alice.epub');
  await reader.setSpeed(550);
  await reader.chapters.selectOption({ label: 'CHAPTER VII. A Mad Tea-Party' });
  await reader.forward.click();
  const word = await reader.currentWord();

  await page.reload();
  await expect(reader.speedLabel).toHaveText('550 wpm');
  await reader.open('alice.epub');
  expect(await reader.currentWord()).toBe(word);
  await expect(reader.chapters).toHaveValue('7');

  // A different book starts at its beginning.
  await reader.open('verwandlung.epub');
  expect(await reader.currentWord()).toBe('DIE');
});

test('only the app’s own files may load (Content Security Policy)', async ({ page }) => {
  await page.goto('./');
  const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(policy).toContain("script-src 'self'");
  expect(policy).toContain("connect-src 'none'");
});

test('meets WCAG 2.1 AA, before and after opening a book', async ({ reader }) => {
  const scan = () =>
    new AxeBuilder({ page: reader.page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect((await scan()).violations).toEqual([]);
  await reader.open('alice.epub');
  expect((await scan()).violations).toEqual([]);
});
