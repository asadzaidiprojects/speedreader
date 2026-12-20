// @vitest-environment jsdom
// The parser uses the browser's DOMParser; jsdom provides one in Node.

import { describe, expect, it } from 'vitest';
import {
  BookError,
  isContentsPage,
  mergeShortChapters,
  paragraphsOf,
  parseEpub,
  parseText,
  resolvePath,
  trimGutenberg,
  type Book,
} from '../../src/book';
import { ZipError } from '../../src/zip';
import { makeEpub, makeZip, xhtml } from './make-epub';

// Long enough (15+ words) that a chapter holding it isn't merged into its neighbour.
const LONG = 'This sentence is long enough that the chapter holding it is never merged into the one before it.';

function text(book: Book): string {
  return book.chapters.flatMap((c) => c.paragraphs).join('\n');
}

function doc(body: string): Document {
  return new DOMParser().parseFromString(xhtml(body), 'application/xhtml+xml');
}

describe('parseEpub', () => {
  it('reads chapters in spine order, titled from an EPUB 3 nav', async () => {
    const book = await parseEpub(
      makeEpub({
        title: 'My Book',
        chapters: [
          { href: 'one.xhtml', body: `<h1>One</h1><p>${LONG}</p>` },
          { href: 'two.xhtml', body: `<h1>Two</h1><p>Second. ${LONG}</p>` },
        ],
        nav: [
          ['The First', 'one.xhtml'],
          ['The Second', 'two.xhtml'],
        ],
      }),
    );
    expect(book.title).toBe('My Book');
    expect(book.chapters.map((c) => c.title)).toEqual(['The First', 'The Second']);
    expect(book.chapters[1]?.paragraphs).toEqual(['Two', `Second. ${LONG}`]);
  });

  it('leaves the nav document itself out of the text', async () => {
    const book = await parseEpub(
      makeEpub({
        chapters: [
          { href: 'a.xhtml', body: `<p>${LONG}</p>` },
          { href: 'b.xhtml', body: `<p>${LONG}</p>` },
        ],
        nav: [
          ['A', 'a.xhtml'],
          ['B', 'b.xhtml'],
        ],
      }),
    );
    expect(text(book)).not.toContain('Contents');
  });

  it('reads titles from an EPUB 2 NCX', async () => {
    const book = await parseEpub(
      makeEpub({
        chapters: [
          { href: 'a.xhtml', body: `<p>${LONG}</p>` },
          { href: 'b.xhtml', body: `<p>${LONG}</p>` },
        ],
        ncx: [
          ['Alpha', 'a.xhtml'],
          ['Beta', 'b.xhtml'],
        ],
      }),
    );
    expect(book.chapters.map((c) => c.title)).toEqual(['Alpha', 'Beta']);
  });

  it('splits a file into chapters where the contents links into it', async () => {
    const book = await parseEpub(
      makeEpub({
        chapters: [
          {
            href: 'all.xhtml',
            body: `<h2 id="c1">I.</h2><p>${LONG}</p><h2><a id="c2"/>II.</h2><p>Two. ${LONG}</p><div id="c3"><p>Three. ${LONG}</p></div>`,
          },
        ],
        ncx: [
          ['First', 'all.xhtml#c1'],
          ['Second', 'all.xhtml#c2'],
          ['Third', 'all.xhtml#c3'],
        ],
      }),
    );
    expect(book.chapters.map((c) => [c.title, c.paragraphs[0]])).toEqual([
      ['First', 'I.'],
      ['Second', 'II.'],
      ['Third', `Three. ${LONG}`],
    ]);
  });

  it('continues a chapter into the next file when the contents says so', async () => {
    const book = await parseEpub(
      makeEpub({
        chapters: [
          { href: 'a.xhtml', body: `<p>Start of one. ${LONG}</p>` },
          { href: 'b.xhtml', body: `<p>Rest of one. ${LONG}</p><p id="two">Start of two. ${LONG}</p>` },
        ],
        ncx: [
          ['One', 'a.xhtml'],
          ['Two', 'b.xhtml#two'],
        ],
      }),
    );
    expect(book.chapters.map((c) => c.title)).toEqual(['One', 'Two']);
    expect(book.chapters[0]?.paragraphs).toHaveLength(2);
  });

  it('joins a heading-only section to the chapter after it', async () => {
    const book = await parseEpub(
      makeEpub({
        chapters: [{ href: 'a.xhtml', body: `<div id="p1"></div><h2 id="c1">1</h2><p>${LONG}</p>` }],
        nav: [
          ['Part One', 'a.xhtml#p1'],
          ['Chapter 1', 'a.xhtml#c1'],
        ],
      }),
    );
    expect(book.chapters.map((c) => c.title)).toEqual(['Part One · Chapter 1']);
  });

  it('ignores a contents list that points everywhere at one page', async () => {
    // Seen in the wild: every NCX entry pointed at the printed contents page.
    const book = await parseEpub(
      makeEpub({
        chapters: [
          { href: 'a.xhtml', body: `<p>An Empty Road</p><p>${LONG}</p>` },
          { href: 'b.xhtml', body: `<p>Strangers</p><p>${LONG}</p>` },
        ],
        ncx: [
          ['An Empty Road 7', 'a.xhtml'],
          ['Strangers 17', 'a.xhtml'],
        ],
      }),
    );
    expect(book.chapters.map((c) => c.title)).toEqual(['An Empty Road', 'Strangers']);
  });

  it('ignores printed page numbers listed as contents entries', async () => {
    const book = await parseEpub(
      makeEpub({
        chapters: [{ href: 'a.xhtml', body: `<p id="c1">${LONG}</p><span id="p5"/><p>${LONG}</p>` }],
        ncx: [
          ['Chapter', 'a.xhtml#c1'],
          ['5', 'a.xhtml#p5'],
        ],
      }),
    );
    expect(book.chapters).toHaveLength(1);
  });

  it('reads books whose paragraphs are <div>s, skipping a printed contents page', async () => {
    // The shape of a real Calibre-converted EPUB.
    const contents = ['Prologue 1', 'An Empty Road 7', 'Strangers 17', 'The Peddler 24', 'The Gleeman 32']
      .map((line) => `<div>${line}</div>`)
      .join('');
    const book = await parseEpub(
      makeEpub({
        chapters: [
          { href: 'toc.xhtml', body: contents },
          {
            href: 'ch1.xhtml',
            body: `<div class="bs1"><span><i>An Empty Road</i></span></div><div class="bs"><span>${LONG}</span></div><div>CHAPTER 2</div>`,
          },
        ],
      }),
    );
    expect(book.chapters).toEqual([{ title: 'An Empty Road', paragraphs: ['An Empty Road', LONG] }]);
  });

  it('skips files marked as not part of the reading order', async () => {
    const book = await parseEpub(
      makeEpub({
        chapters: [
          { href: 'a.xhtml', body: `<p>${LONG}</p>` },
          { href: 'notes.xhtml', body: '<p>Endnotes that are not read in order.</p>', linear: false },
        ],
      }),
    );
    expect(text(book)).not.toContain('Endnotes');
  });

  it('finds files in nested folders, with spaces and ../ in their links', async () => {
    const book = await parseEpub(
      makeEpub({
        opfPath: 'OPS/package/book.opf',
        chapters: [
          { href: '../Text/chapter%20one.xhtml', body: `<p>${LONG}</p>` },
          { href: '../Text/chapter%20two.xhtml', body: `<p>Two. ${LONG}</p>` },
        ],
        nav: [
          ['One', '../Text/chapter%20one.xhtml'],
          ['Two', '../Text/chapter%20two.xhtml'],
        ],
      }),
    );
    expect(book.chapters.map((c) => c.title)).toEqual(['One', 'Two']);
  });

  it('reads uncompressed EPUBs', async () => {
    const book = await parseEpub(makeEpub({ stored: true, chapters: [{ href: 'a.xhtml', body: `<p>${LONG}</p>` }] }));
    expect(text(book)).toBe(LONG);
  });

  it('reads chapters that are HTML rather than well-formed XHTML', async () => {
    // &nbsp; and an unclosed <br>, which an XML parser rejects.
    const html = `<html><head><title>x</title></head><body><p>Hello&nbsp;there<br>${LONG}</p></body></html>`;
    expect(text(await parseEpub(singleFileEpub(html)))).toBe(`Hello there ${LONG}`);
  });

  it('drops Project Gutenberg’s header and licence', async () => {
    const book = await parseEpub(
      makeEpub({
        chapters: [
          {
            href: 'a.xhtml',
            body: `<p>The Project Gutenberg eBook of X</p><p>*** START OF THE PROJECT GUTENBERG EBOOK X ***</p><p>${LONG}</p>`,
          },
          {
            href: 'b.xhtml',
            body: `<p>The end. ${LONG}</p><p>*** END OF THE PROJECT GUTENBERG EBOOK X ***</p><p>Licence…</p>`,
          },
          { href: 'c.xhtml', body: '<p>THE FULL PROJECT GUTENBERG LICENSE and much more text.</p>' },
        ],
      }),
    );
    expect(text(book)).toBe(`${LONG}\nThe end. ${LONG}`);
  });

  it('explains what is wrong with a broken EPUB', async () => {
    await expect(parseEpub(new TextEncoder().encode('nope').buffer)).rejects.toThrow(ZipError);
    await expect(parseEpub(makeZip([{ name: 'mimetype', content: 'x' }]))).rejects.toThrow(/container\.xml/);
    const noPackage = makeZip([
      {
        name: 'META-INF/container.xml',
        content: '<container><rootfiles><rootfile full-path="missing.opf"/></rootfiles></container>',
      },
    ]);
    await expect(parseEpub(noPackage)).rejects.toThrow(/missing\.opf/);
    await expect(parseEpub(makeEpub({ chapters: [{ href: 'a.xhtml', body: '<img src="x.png"/>' }] }))).rejects.toThrow(
      BookError,
    );
  });
});

/** An EPUB whose only chapter is exactly `content`, not wrapped by the builder. */
function singleFileEpub(content: string): ArrayBuffer {
  return makeZip([
    { name: 'mimetype', content: 'application/epub+zip', stored: true },
    {
      name: 'META-INF/container.xml',
      content:
        '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>',
    },
    {
      name: 'content.opf',
      content:
        '<package xmlns="http://www.idpf.org/2007/opf"><metadata/><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
    },
    { name: 'a.xhtml', content },
  ]);
}

describe('paragraphsOf', () => {
  it('starts a new paragraph at each block, and keeps inline text together', () => {
    expect(paragraphsOf(doc('<h1>Title</h1><p>One <i>two</i> three</p><div>Four<br/>five</div>'))).toEqual([
      'Title',
      'One two three',
      'Four five',
    ]);
  });

  it('collapses whitespace and removes soft hyphens', () => {
    expect(paragraphsOf(doc('<p>  wonder\u00ADful\n\n  day\u00A0 </p>'))).toEqual(['wonderful day']);
  });

  it('leaves out page numbers', () => {
    expect(
      paragraphsOf(
        doc(
          '<p>before <span class="pagenum">[Pg 12]</span>after</p><span epub:type="pagebreak" title="13">13</span><div role="doc-pagebreak">14</div>',
        ),
      ),
    ).toEqual(['before after']);
  });

  it('leaves out footnote markers but keeps links in the text', () => {
    expect(
      paragraphsOf(
        doc(
          '<p>A fact<a href="#n1">1</a> and another<a epub:type="noteref" href="#n2">*</a>, see <a href="x.xhtml">the map</a>.</p>',
        ),
      ),
    ).toEqual(['A fact and another, see the map.']);
  });

  it('leaves out paragraphs that are only a link (contents entries)', () => {
    expect(paragraphsOf(doc('<p><a href="c1.xhtml">Chapter One</a></p><p>Story.</p>'))).toEqual(['Story.']);
  });

  it('ignores scripts, styles and images', () => {
    expect(paragraphsOf(doc('<style>p{}</style><script>x()</script><p>Text<img alt="pic" src="a.png"/></p>'))).toEqual([
      'Text',
    ]);
  });
});

describe('isContentsPage', () => {
  it('spots a printed contents page', () => {
    expect(isContentsPage(['Prologue 1', 'One 7', 'Two 17', 'Three 24', 'Four 32'])).toBe(true);
    expect(isContentsPage(['Contents', 'Down the Rabbit-Hole'])).toBe(true);
    expect(isContentsPage(['Table of Contents'])).toBe(true);
  });

  it("doesn't mistake prose for one", () => {
    expect(isContentsPage(['It was 1984', 'Short', 'He was 12', 'A long day', 'Night'])).toBe(false);
    expect(isContentsPage(['Chapter 1 is where it starts', 'Contents of the box were…'])).toBe(false);
  });
});

describe('mergeShortChapters', () => {
  it('joins a very short chapter to the one before', () => {
    expect(
      mergeShortChapters([
        { title: 'Title page', paragraphs: ['Alice', 'by Lewis Carroll'] },
        { title: 'Edition', paragraphs: ['THE MILLENNIUM FULCRUM EDITION 3.0'] },
        { title: 'One', paragraphs: [LONG] },
      ]),
    ).toEqual([
      { title: 'Title page', paragraphs: ['Alice', 'by Lewis Carroll', 'THE MILLENNIUM FULCRUM EDITION 3.0'] },
      { title: 'One', paragraphs: [LONG] },
    ]);
  });
});

describe('trimGutenberg', () => {
  it('leaves books without the markers alone', () => {
    const chapters = [{ title: 'A', paragraphs: ['x', 'y'] }];
    expect(trimGutenberg(chapters)).toEqual(chapters);
  });

  it('accepts the older "THIS PROJECT GUTENBERG" wording', () => {
    const result = trimGutenberg([
      {
        title: 'A',
        paragraphs: [
          'header',
          '***START OF THIS PROJECT GUTENBERG EBOOK X***',
          'story',
          '*** END OF THIS PROJECT GUTENBERG EBOOK',
          'licence',
        ],
      },
    ]);
    expect(result[0]?.paragraphs).toEqual(['story']);
  });
});

describe('resolvePath', () => {
  it.each([
    ['OEBPS/content.opf', 'ch1.xhtml', 'OEBPS/ch1.xhtml'],
    ['OEBPS/content.opf', 'Text/ch1.xhtml#top', 'OEBPS/Text/ch1.xhtml'],
    ['OPS/pkg/book.opf', '../Text/a%20b.xhtml', 'OPS/Text/a b.xhtml'],
    ['content.opf', './ch1.xhtml', 'ch1.xhtml'],
    ['content.opf', 'bad%E0.xhtml', 'bad%E0.xhtml'],
  ])('%s + %s → %s', (from, href, expected) => {
    expect(resolvePath(from, href)).toBe(expected);
  });
});

describe('parseText', () => {
  it('splits on blank lines and rejoins hard-wrapped lines', () => {
    const book = parseText('\uFEFFFirst line\r\nwraps here.\r\n\r\nSecond paragraph.\n', 'notes.txt');
    expect(book).toEqual({
      title: 'notes',
      chapters: [{ title: 'notes', paragraphs: ['First line wraps here.', 'Second paragraph.'] }],
    });
  });

  it('drops Project Gutenberg’s header and licence', () => {
    const book = parseText(
      'Header\n\n*** START OF THE PROJECT GUTENBERG EBOOK X ***\n\nStory.\n\n*** END OF THE PROJECT GUTENBERG EBOOK X ***\n\nLicence',
      'x.txt',
    );
    expect(text(book)).toBe('Story.');
  });

  it('refuses an empty file', () => {
    expect(() => parseText(' \n\n ', 'empty.txt')).toThrow(BookError);
  });
});
