// Turns an EPUB or a plain text file into chapters of readable paragraphs,
// leaving out what isn't the story: contents pages, page numbers, footnote
// markers and Project Gutenberg's licence.

import { openZip, type Zip } from './zip';

export interface Chapter {
  title: string;
  paragraphs: string[];
}

export interface Book {
  title: string;
  chapters: Chapter[];
}

export class BookError extends Error {
  override name = 'BookError';
}

const BLOCK =
  /^(p|div|h[1-6]|li|ul|ol|blockquote|pre|dd|dt|dl|td|th|tr|table|section|article|aside|header|footer|figure|figcaption|hr|nav|main|body)$/;
const SKIP = /^(script|style|head|title|svg|math|img|rt|rp)$/;
const HTML_TYPES = new Set(['application/xhtml+xml', 'text/html']);

// ---------- EPUB ----------

export async function parseEpub(buffer: ArrayBuffer): Promise<Book> {
  const zip = openZip(buffer);

  const container = await zip.text('META-INF/container.xml');
  const opfPath = container && attr(first(parseXml(container), 'rootfile'), 'full-path');
  if (!opfPath) throw new BookError("This EPUB doesn't say where its contents are (no container.xml).");
  const opfText = await zip.text(opfPath);
  if (!opfText) throw new BookError(`This EPUB is missing its package file (${opfPath}).`);
  const opf = parseXml(opfText);

  interface Item {
    path: string;
    type: string;
    properties: string;
  }
  const manifest = new Map<string, Item>();
  for (const item of all(opf, 'item')) {
    const id = attr(item, 'id');
    const href = attr(item, 'href');
    if (id && href) {
      manifest.set(id, {
        path: resolvePath(opfPath, href),
        type: attr(item, 'media-type') ?? '',
        properties: attr(item, 'properties') ?? '',
      });
    }
  }

  const items = [...manifest.values()];
  const nav = items.find((i) => i.properties.split(/\s+/).includes('nav'));
  const ncx = items.find((i) => i.type === 'application/x-dtbncx+xml');
  const listed = nav ? await navEntries(zip, nav.path) : ncx ? await ncxEntries(zip, ncx.path) : [];
  // Some contents files point every entry at the same place: those can't be used.
  const toc = new Set(listed.map((e) => `${e.path}#${e.fragment}`)).size >= 2 ? listed : [];

  const chapters: Chapter[] = [];
  for (const ref of all(opf, 'itemref')) {
    if (attr(ref, 'linear') === 'no') continue;
    const item = manifest.get(attr(ref, 'idref') ?? '');
    if (!item || item === nav || !HTML_TYPES.has(item.type)) continue;
    const source = await zip.text(item.path);
    if (!source) continue;
    const doc = parseXhtml(source);

    // A file can hold several chapters: the contents then links to anchors in it.
    const entries = toc.filter((e) => e.path === item.path);
    const anchorTitles = new Map<string, string>();
    for (const e of entries) if (e.fragment && !anchorTitles.has(e.fragment)) anchorTitles.set(e.fragment, e.label);
    const { paragraphs, marks } = extract(doc, new Set(anchorTitles.keys()));

    const fileEntry = entries.find((e) => !e.fragment);
    const starts = [
      { at: 0, title: fileEntry?.label ?? '' },
      ...marks.map((m) => ({ at: m.at, title: anchorTitles.get(m.id) ?? '' })),
    ];
    let carried = '';
    starts.forEach((start, i) => {
      const section = cleanParagraphs(paragraphs.slice(start.at, starts[i + 1]?.at ?? paragraphs.length));
      const title = [carried, start.title].filter(Boolean).join(' · ');
      if (section.length === 0) {
        // An empty section is a heading for the next one ("Part One" then "Chapter 1").
        if (i > 0) carried = title;
        return;
      }
      carried = '';
      if (isContentsPage(section)) return;
      const previous = chapters.at(-1);
      // Text before this file's first contents entry carries on the previous chapter.
      if (i === 0 && !fileEntry && toc.length > 0 && previous) previous.paragraphs.push(...section);
      else chapters.push({ title: title || fallbackTitle(section, doc), paragraphs: section });
    });
  }

  const trimmed = mergeShortChapters(trimGutenberg(chapters).filter((c) => c.paragraphs.length > 0));
  if (trimmed.length === 0) throw new BookError('No readable text was found in this EPUB.');

  const title = collapse(first(opf, 'title')?.textContent ?? '');
  return { title, chapters: trimmed };
}

/** Without a contents entry: the chapter's heading if it starts with one, else the file's title. */
function fallbackTitle(paragraphs: string[], doc: Document): string {
  const opening = paragraphs[0] ?? '';
  if (opening.length <= 60) return opening;
  return collapse(first(doc, 'title')?.textContent ?? '') || truncate(opening, 50);
}

interface TocEntry {
  path: string;
  fragment: string;
  label: string;
}

function tocEntry(from: string, href: string | undefined, label: string): TocEntry | null {
  // Printed page numbers sometimes appear as contents entries: they aren't chapters.
  if (!href || !label || /^[\d\s]+$/.test(label)) return null;
  const hash = href.indexOf('#');
  return { path: resolvePath(from, href), fragment: hash >= 0 ? decodeFragment(href.slice(hash + 1)) : '', label };
}

/** EPUB 3: the contents is a <nav epub:type="toc"> in an XHTML file. */
async function navEntries(zip: Zip, path: string): Promise<TocEntry[]> {
  const source = await zip.text(path);
  if (!source) return [];
  const navs = all(parseXhtml(source), 'nav');
  const toc =
    navs.find((n) => /\btoc\b/.test(semantics(n))) ?? navs.find((n) => !/page-list|landmarks/.test(semantics(n)));
  return (toc ? all(toc, 'a') : [])
    .map((a) => tocEntry(path, attr(a, 'href'), collapse(a.textContent)))
    .filter((e) => e !== null);
}

/** EPUB 2: the contents is the navMap of an NCX file. */
async function ncxEntries(zip: Zip, path: string): Promise<TocEntry[]> {
  const source = await zip.text(path);
  if (!source) return [];
  const navMap = first(parseXml(source), 'navMap');
  return (navMap ? all(navMap, 'navPoint') : [])
    .map((point) => {
      // Only this point's own label and link, not its children's.
      const content = [...point.children].find((c) => c.localName === 'content');
      const navLabel = [...point.children].find((c) => c.localName === 'navLabel');
      return tocEntry(path, attr(content, 'src'), collapse(navLabel?.textContent ?? ''));
    })
    .filter((e) => e !== null);
}

// ---------- Plain text ----------

export function parseText(text: string, fileName: string): Book {
  const paragraphs = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n\s*\r?\n/)
    .map(collapse)
    .filter(Boolean);
  const name = fileName.replace(/\.[^.]+$/, '');
  const chapters = trimGutenberg([{ title: name, paragraphs }]).filter((c) => c.paragraphs.length > 0);
  if (chapters.length === 0) throw new BookError('This file has no text in it.');
  return { title: name, chapters };
}

// ---------- Text extraction ----------

/**
 * The text of each block-level element, in order. Text in links counts, except
 * where a whole paragraph is one link (a contents entry) or a link is a footnote
 * marker. Page numbers are left out.
 */
export function paragraphsOf(doc: Document): string[] {
  return extract(doc).paragraphs;
}

/**
 * The paragraphs, plus where each of the given anchors (element ids) falls:
 * `at` is the index of the first paragraph after it.
 */
export function extract(
  doc: Document,
  anchors: ReadonlySet<string> = new Set(),
): { paragraphs: string[]; marks: { at: number; id: string }[] } {
  const root = first(doc, 'body') ?? doc.documentElement;
  const paragraphs: string[] = [];
  const marks: { at: number; id: string }[] = [];
  let text = '';
  let textOutsideLinks = '';

  const flush = () => {
    const t = collapse(text);
    if (t && collapse(textOutsideLinks)) paragraphs.push(t);
    text = textOutsideLinks = '';
  };

  const walk = (node: Node, inLink: boolean) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
        const value = child.nodeValue ?? '';
        text += value;
        if (!inLink) textOutsideLinks += value;
      } else if (child instanceof Element) {
        const id = child.getAttribute('id') ?? (child.localName === 'a' ? child.getAttribute('name') : null);
        if (id !== null && anchors.has(id)) {
          flush();
          marks.push({ at: paragraphs.length, id });
        }
        const tag = child.localName.toLowerCase();
        if (SKIP.test(tag) || isPageNumber(child)) continue;
        if (tag === 'br') {
          text += ' ';
          continue;
        }
        const isLink = tag === 'a' && child.hasAttribute('href');
        if (isLink && isNoteMarker(child)) continue;
        const block = BLOCK.test(tag);
        if (block) flush();
        walk(child, inLink || isLink);
        if (block) flush();
      }
    }
  };
  walk(root, false);
  flush();
  return { paragraphs, marks };
}

function semantics(el: Element): string {
  return `${attr(el, 'epub:type') ?? ''} ${attr(el, 'role') ?? ''}`;
}

function isPageNumber(el: Element): boolean {
  return /\bpagebreak\b/.test(semantics(el)) || /\bpagenum\b/.test(attr(el, 'class') ?? '');
}

function isNoteMarker(a: Element): boolean {
  return /\bnoteref\b/.test(semantics(a)) || /^\[?[\d*†‡§]+\]?$/.test(collapse(a.textContent));
}

/** Drops bare "CHAPTER 12" headings: the chapter menu already shows where you are. */
export function cleanParagraphs(paragraphs: string[]): string[] {
  return paragraphs.filter((p) => !/^(chapter|part|book)\s+(\d+|[ivxlc]+)\.?$/i.test(p));
}

const SHORT_CHAPTER_WORDS = 15;

/** A title page or an edition line isn't worth a chapter: it joins the one before. */
export function mergeShortChapters(chapters: Chapter[]): Chapter[] {
  const result: Chapter[] = [];
  for (const chapter of chapters) {
    const previous = result.at(-1);
    const words = chapter.paragraphs.join(' ').split(' ').length;
    if (previous && words < SHORT_CHAPTER_WORDS) previous.paragraphs.push(...chapter.paragraphs);
    else result.push({ ...chapter, paragraphs: [...chapter.paragraphs] });
  }
  return result;
}

/** A contents page: headed "Contents", or mostly lines ending in a page number. */
export function isContentsPage(paragraphs: string[]): boolean {
  if (/^(table of )?contents\.?$/i.test(paragraphs[0] ?? '')) return true;
  const paged = paragraphs.filter((p) => /\s\d+$/.test(p)).length;
  return paragraphs.length >= 5 && paged / paragraphs.length > 0.5;
}

const GUTENBERG_START = /^\*{3}\s*START OF (THE|THIS) PROJECT GUTENBERG/i;
const GUTENBERG_END = /^\*{3}\s*END OF (THE|THIS) PROJECT GUTENBERG/i;

/** Keeps only what is between Project Gutenberg's START and END lines, if it has them. */
export function trimGutenberg(chapters: Chapter[]): Chapter[] {
  const result = chapters.map((c) => ({ ...c, paragraphs: [...c.paragraphs] }));
  const startChapter = result.findIndex((c) => c.paragraphs.some((p) => GUTENBERG_START.test(p)));
  if (startChapter >= 0) {
    const c = result[startChapter];
    if (c) c.paragraphs = c.paragraphs.slice(c.paragraphs.findIndex((p) => GUTENBERG_START.test(p)) + 1);
    result.splice(0, startChapter);
  }
  const endChapter = result.findIndex((c) => c.paragraphs.some((p) => GUTENBERG_END.test(p)));
  if (endChapter >= 0) {
    const c = result[endChapter];
    if (c)
      c.paragraphs = c.paragraphs.slice(
        0,
        c.paragraphs.findIndex((p) => GUTENBERG_END.test(p)),
      );
    result.splice(endChapter + 1);
  }
  return result;
}

// ---------- Helpers ----------

/** Resolves an href against the file it appears in, dropping any #fragment. */
export function resolvePath(from: string, href: string): string {
  const parts = from.split('/').slice(0, -1);
  let path = href.split('#')[0] ?? '';
  try {
    path = decodeURIComponent(path);
  } catch {
    // Leave a malformed escape as it is.
  }
  for (const segment of path.split('/')) {
    if (segment === '..') parts.pop();
    else if (segment && segment !== '.') parts.push(segment);
  }
  return parts.join('/');
}

function decodeFragment(fragment: string): string {
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}

function collapse(s: string | null): string {
  return (s ?? '')
    .replace(/[\u00AD\u200B\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function parseXml(source: string): Document {
  return new DOMParser().parseFromString(source, 'application/xml');
}

/** XHTML that isn't well-formed (e.g. it uses &nbsp;) is read as HTML instead. */
function parseXhtml(source: string): Document {
  const doc = new DOMParser().parseFromString(source, 'application/xhtml+xml');
  if (doc.getElementsByTagName('parsererror').length === 0) return doc;
  return new DOMParser().parseFromString(source, 'text/html');
}

/** Elements by local name, whatever their namespace prefix (dc:title, opf:item…). */
function all(root: Document | Element, localName: string): Element[] {
  return [...root.getElementsByTagNameNS('*', localName)];
}

function first(root: Document | Element, localName: string): Element | undefined {
  return all(root, localName)[0];
}

function attr(el: Element | undefined, name: string): string | undefined {
  return el?.getAttribute(name) ?? undefined;
}
