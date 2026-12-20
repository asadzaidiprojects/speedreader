// Builds small EPUBs (ZIP archives) in memory, so each test can describe
// exactly the structure it's about.

import { posix } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

export interface ZipFile {
  name: string;
  content: string | Uint8Array;
  /** Store without compression, as the EPUB spec requires for "mimetype". */
  stored?: boolean;
}

export function makeZip(files: ZipFile[], comment = ''): ArrayBuffer {
  const encoder = new TextEncoder();
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const name = encoder.encode(file.name);
    const data = typeof file.content === 'string' ? encoder.encode(file.content) : file.content;
    const body = file.stored ? data : new Uint8Array(deflateRawSync(data));
    const method = file.stored ? 0 : 8;
    const crc = crc32(data);

    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(8, method, true);
    header.setUint32(14, crc, true);
    header.setUint32(18, body.length, true);
    header.setUint32(22, data.length, true);
    header.setUint16(26, name.length, true);
    local.push(new Uint8Array(header.buffer), name, body);

    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint16(10, method, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, body.length, true);
    entry.setUint32(24, data.length, true);
    entry.setUint16(28, name.length, true);
    entry.setUint32(42, offset, true);
    central.push(new Uint8Array(entry.buffer), name);

    offset += 30 + name.length + body.length;
  }

  const centralSize = central.reduce((n, part) => n + part.length, 0);
  const commentBytes = encoder.encode(comment);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  end.setUint16(20, commentBytes.length, true);

  return concat([...local, ...central, new Uint8Array(end.buffer), commentBytes]);
}

function concat(parts: Uint8Array[]): ArrayBuffer {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out.buffer;
}

export interface EpubChapter {
  /** Path relative to the package file, e.g. "Text/ch1.xhtml". */
  href: string;
  body: string;
  linear?: boolean;
}

export interface EpubOptions {
  title?: string;
  /** Where the package file lives. */
  opfPath?: string;
  chapters: EpubChapter[];
  /** EPUB 3 contents: [label, href] pairs, written as a nav document. */
  nav?: [string, string][];
  /** EPUB 2 contents: [label, href] pairs, written as an NCX file. */
  ncx?: [string, string][];
  /** Store every file uncompressed. */
  stored?: boolean;
}

export function xhtml(body: string, title = 'Chapter'): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>${title}</title></head>
<body>${body}</body>
</html>`;
}

export function makeEpub(options: EpubOptions): ArrayBuffer {
  const opfPath = options.opfPath ?? 'OEBPS/content.opf';
  const dir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const stored = options.stored ?? false;
  const files: ZipFile[] = [
    { name: 'mimetype', content: 'application/epub+zip', stored: true },
    {
      name: 'META-INF/container.xml',
      content: `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="${opfPath}" media-type="application/oebps-package+xml"/></rootfiles>
</container>`,
      stored,
    },
  ];

  const items: string[] = [];
  const spine: string[] = [];
  options.chapters.forEach((chapter, i) => {
    items.push(`<item id="c${String(i)}" href="${chapter.href}" media-type="application/xhtml+xml"/>`);
    spine.push(`<itemref idref="c${String(i)}"${chapter.linear === false ? ' linear="no"' : ''}/>`);
    files.push({ name: posix.normalize(dir + decodeURIComponent(chapter.href)), content: xhtml(chapter.body), stored });
  });

  if (options.nav) {
    const links = options.nav.map(([label, href]) => `<li><a href="${href}">${label}</a></li>`).join('');
    items.push('<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>');
    spine.unshift('<itemref idref="nav"/>');
    files.push({
      name: `${dir}nav.xhtml`,
      content: xhtml(`<nav epub:type="toc"><h1>Contents</h1><ol>${links}</ol></nav>`),
      stored,
    });
  }
  if (options.ncx) {
    const points = options.ncx
      .map(
        ([label, href], i) =>
          `<navPoint id="n${String(i)}"><navLabel><text>${label}</text></navLabel><content src="${href}"/></navPoint>`,
      )
      .join('');
    items.push('<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>');
    files.push({
      name: `${dir}toc.ncx`,
      content: `<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><navMap>${points}</navMap></ncx>`,
      stored,
    });
  }

  files.push({
    name: opfPath,
    content: `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${options.title ?? 'Test Book'}</dc:title></metadata>
  <manifest>${items.join('')}</manifest>
  <spine>${spine.join('')}</spine>
</package>`,
    stored,
  });
  return makeZip(files);
}
