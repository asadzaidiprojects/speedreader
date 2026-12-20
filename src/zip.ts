// A minimal ZIP reader: enough to read the files inside an EPUB.
// Uses the browser's built-in DecompressionStream, so there are no dependencies.

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const STORED = 0;
const DEFLATED = 8;

interface Entry {
  method: number;
  compressedSize: number;
  localHeader: number;
}

export class ZipError extends Error {
  override name = 'ZipError';
}

export interface Zip {
  readonly names: readonly string[];
  /** The file's text (UTF-8), or null if the archive has no such file. */
  text(name: string): Promise<string | null>;
}

export function openZip(buffer: ArrayBuffer): Zip {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder();

  const eocd = findEndOfCentralDirectory(view);
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);

  const entries = new Map<string, Entry>();
  for (let n = 0; n < count; n++) {
    if (p + 46 > buffer.byteLength || view.getUint32(p, true) !== CENTRAL_SIGNATURE) {
      throw new ZipError('The file is damaged: its table of contents is cut short.');
    }
    const nameLength = view.getUint16(p + 28, true);
    const extraLength = view.getUint16(p + 30, true);
    const commentLength = view.getUint16(p + 32, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLength));
    entries.set(name, {
      method: view.getUint16(p + 10, true),
      compressedSize: view.getUint32(p + 20, true),
      localHeader: view.getUint32(p + 42, true),
    });
    p += 46 + nameLength + extraLength + commentLength;
  }

  return {
    names: [...entries.keys()],
    async text(name) {
      const entry = entries.get(name);
      if (!entry) return null;
      const h = entry.localHeader;
      if (h + 30 > buffer.byteLength || view.getUint32(h, true) !== LOCAL_SIGNATURE) {
        throw new ZipError(`The file is damaged: can't find ${name}.`);
      }
      const start = h + 30 + view.getUint16(h + 26, true) + view.getUint16(h + 28, true);
      const data = bytes.slice(start, start + entry.compressedSize);
      if (entry.method === STORED) return decoder.decode(data);
      if (entry.method === DEFLATED) return decoder.decode(await inflate(data));
      throw new ZipError(`${name} uses a compression method this reader doesn't support.`);
    },
  };
}

function findEndOfCentralDirectory(view: DataView): number {
  // The record is 22 bytes, followed by a comment of up to 65535 bytes.
  const last = view.byteLength - 22;
  for (let i = last; i >= Math.max(0, last - 0xffff); i--) {
    if (view.getUint32(i, true) === EOCD_SIGNATURE) return i;
  }
  throw new ZipError("This isn't an EPUB file (it isn't a ZIP archive).");
}

async function inflate(data: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  }).pipeThrough(new DecompressionStream('deflate-raw'));
  try {
    return await new Response(stream).arrayBuffer();
  } catch {
    throw new ZipError('The file is damaged: part of it could not be decompressed.');
  }
}
