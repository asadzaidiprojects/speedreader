import { join } from 'node:path';
import { test as base, expect, type Page } from '@playwright/test';

export { expect };

export const FIXTURES = join(import.meta.dirname, '..', 'fixtures');

interface Fixtures {
  reader: ReaderPage;
}

export const test = base.extend<Fixtures & { failOnConsoleErrors: undefined }>({
  // Any console error, uncaught exception or CSP violation fails the test.
  failOnConsoleErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
      });
      page.on('pageerror', (err) => errors.push(err.message));
      await use(undefined);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
  reader: async ({ page }, use) => {
    await page.goto('./');
    await use(new ReaderPage(page));
  },
});

/** Drives the app the way a person would. */
export class ReaderPage {
  readonly title;
  readonly message;
  readonly word;
  readonly pivot;
  readonly context;
  readonly chapters;
  readonly play;
  readonly back;
  readonly forward;
  readonly speed;
  readonly speedLabel;
  readonly position;
  readonly chapterBar;
  readonly chapterLine;

  constructor(readonly page: Page) {
    this.title = page.getByRole('heading', { level: 1 });
    this.message = page.locator('#message');
    this.word = page.locator('#word');
    this.pivot = page.locator('#word .pivot');
    this.context = page.locator('#context');
    this.chapters = page.getByLabel('Chapter', { exact: true });
    this.play = page.locator('#play');
    this.back = page.locator('#back');
    this.forward = page.locator('#forward');
    this.speed = page.getByLabel('Words per minute');
    this.speedLabel = page.locator('#wpm-label');
    this.position = page.locator('#position');
    this.chapterBar = page.getByRole('progressbar', { name: 'Progress through chapter' });
    this.chapterLine = page.locator('#chapter-line');
  }

  async open(fileName: string): Promise<void> {
    await this.page.locator('#file').setInputFiles(join(FIXTURES, fileName));
    await this.loaded();
    await expect(this.word).toBeVisible();
  }

  async openText(name: string, text: string): Promise<void> {
    await this.page.locator('#file').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
    await this.loaded();
  }

  /** Waits until the file chosen has finished opening (or failing to). */
  async loaded(): Promise<void> {
    await expect(this.page.locator('body')).not.toHaveAttribute('aria-busy', 'true');
  }

  /** The word on screen, with the pivot letter in place. */
  async currentWord(): Promise<string> {
    return (await this.word.textContent())?.trim() ?? '';
  }

  /** The highlighted word in the paused context. */
  async markedWord(): Promise<string> {
    return (await this.context.locator('mark').textContent()) ?? '';
  }

  async setSpeed(wpm: number): Promise<void> {
    await this.speed.fill(String(wpm));
    await expect(this.speedLabel).toHaveText(`${String(wpm)} wpm`);
  }

  /** Presses a key with focus on the page itself, not a control. */
  async key(key: string): Promise<void> {
    await this.page.locator('body').focus();
    await this.page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    await this.page.keyboard.press(key);
  }
}
