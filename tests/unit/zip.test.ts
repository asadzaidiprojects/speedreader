import { describe, expect, it } from 'vitest';
import { ZipError, openZip } from '../../src/zip';
import { makeZip } from './make-epub';

describe('openZip', () => {
  it('reads compressed and stored files', async () => {
    const zip = openZip(
      makeZip([
        { name: 'a.txt', content: 'compressed '.repeat(100) },
        { name: 'b.txt', content: 'stored', stored: true },
      ]),
    );
    expect(zip.names).toEqual(['a.txt', 'b.txt']);
    expect(await zip.text('a.txt')).toBe('compressed '.repeat(100));
    expect(await zip.text('b.txt')).toBe('stored');
  });

  it('keeps non-English names and text intact', async () => {
    const zip = openZip(makeZip([{ name: 'Kapitel/Größe – 1.xhtml', content: '»Gregor« 東京' }]));
    expect(await zip.text('Kapitel/Größe – 1.xhtml')).toBe('»Gregor« 東京');
  });

  it('returns null for a file that is not there', async () => {
    expect(await openZip(makeZip([{ name: 'a', content: 'x' }])).text('b')).toBeNull();
  });

  it('finds its table of contents behind a long archive comment', async () => {
    const zip = openZip(makeZip([{ name: 'a', content: 'x' }], 'c'.repeat(60_000)));
    expect(await zip.text('a')).toBe('x');
  });

  it('reads an empty archive', () => {
    expect(openZip(makeZip([])).names).toEqual([]);
  });

  it("says when the file isn't a ZIP at all", () => {
    expect(() => openZip(new TextEncoder().encode('<html>not a book</html>').buffer)).toThrow(ZipError);
    expect(() => openZip(new ArrayBuffer(0))).toThrow(/isn't an EPUB/);
  });

  it('says when the archive is cut short', () => {
    const whole = new Uint8Array(makeZip([{ name: 'a', content: 'x'.repeat(500) }]));
    // Keep the end record but point it at a central directory that isn't there.
    const end = whole.slice(whole.length - 22);
    new DataView(end.buffer).setUint32(16, 10_000, true);
    expect(() => openZip(end.buffer)).toThrow(/damaged/);
  });

  it('says when compressed data is corrupt', async () => {
    const bytes = new Uint8Array(makeZip([{ name: 'a', content: 'hello world '.repeat(50) }]));
    bytes[31] = 0xff; // first byte of the compressed data: an invalid block type
    await expect(openZip(bytes.buffer).text('a')).rejects.toThrow(ZipError);
  });

  it('refuses compression methods other than deflate', async () => {
    const bytes = new Uint8Array(makeZip([{ name: 'a', content: 'x' }]));
    const view = new DataView(bytes.buffer);
    const central = bytes.length - 22 - 47; // 46-byte entry + 1-byte name
    view.setUint16(central + 10, 14, true); // LZMA
    await expect(openZip(bytes.buffer).text('a')).rejects.toThrow(/compression method/);
  });
});
