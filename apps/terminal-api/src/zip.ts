// A zip reader for GitHub's artifact archives (./githubActions; PIPESCOPE-281), with what a Worker
// already has: the central directory read by hand, and each entry stored or deflated, the deflated ones
// inflated with DecompressionStream("deflate-raw"). Enough for an artifact's few small files; not a
// general zip library (no zip64, no encryption, no data descriptors needed, since the central
// directory carries every size).

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;

/** The most bytes one entry may inflate to: a verified build's result and its program's sources come to far less. */
export const ZIP_ENTRY_LIMIT = 8_000_000;

async function inflate(data: Uint8Array, limit: number): Promise<Uint8Array> {
  const stream = new Response(data).body!.pipeThrough(new DecompressionStream("deflate-raw"));
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > limit) throw new Error(`a zip entry is larger than ${limit} bytes`);
    chunks.push(chunk);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** Every file in a zip, by name. */
export async function readZip(bytes: Uint8Array, { maxEntryBytes = ZIP_ENTRY_LIMIT }: { maxEntryBytes?: number } = {}): Promise<Map<string, Uint8Array>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65_535); i--) {
    if (view.getUint32(i, true) === END) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("not a zip: no end of central directory");
  const entries = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const files = new Map<string, Uint8Array>();
  for (let n = 0; n < entries; n++) {
    if (view.getUint32(at, true) !== CENTRAL) throw new Error("not a zip: a broken central directory");
    const method = view.getUint16(at + 10, true);
    const compressed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extra = view.getUint16(at + 30, true);
    const comment = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extra + comment;
    if (name.endsWith("/")) continue;
    if (size > maxEntryBytes) throw new Error(`the zip entry ${name} is larger than ${maxEntryBytes} bytes`);
    if (view.getUint32(local, true) !== LOCAL) throw new Error(`not a zip: no local header for ${name}`);
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + compressed);
    if (method === 0) files.set(name, data.slice());
    else if (method === 8) files.set(name, await inflate(data, maxEntryBytes));
    else throw new Error(`the zip entry ${name} uses compression method ${method}`);
  }
  return files;
}
