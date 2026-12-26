/**
 * A plain PNG writer for the template's baked pictures (8-bit RGBA, no filter). Not a canvas: a canvas keeps its pixels premultiplied, and the light's
 * pictures are faint (a strength of a few levels), where premultiplying throws the colour away. The bytes are exactly the baker's. `deflate` is the
 * browser's CompressionStream('deflate') in the app and zlib in the tests.
 */
const TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc = (bytes: Uint8Array): number => { let c = 0xffffffff; for (const b of bytes) c = TABLE[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const u32 = (v: number) => new Uint8Array([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
function chunk(type: string, data: Uint8Array): Uint8Array {
  const head = new Uint8Array([...type].map(ch => ch.charCodeAt(0))), body = new Uint8Array(head.length + data.length); body.set(head); body.set(data, head.length);
  const out = new Uint8Array(12 + data.length); out.set(u32(data.length)); out.set(body, 4); out.set(u32(crc(body)), 8 + data.length); return out;
}
export type Deflate = (raw: Uint8Array) => Promise<Uint8Array> | Uint8Array;
/** Browser deflate (zlib format) through CompressionStream. */
export const streamDeflate: Deflate = async raw => new Uint8Array(await new Response(new Blob([raw as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
export async function encodePng(w: number, h: number, rgba: Uint8Array, deflate: Deflate = streamDeflate): Promise<Uint8Array> {
  const raw = new Uint8Array(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1); }
  const ihdr = new Uint8Array(13); ihdr.set(u32(w)); ihdr.set(u32(h), 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', await deflate(raw)), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out;
}
export const dataUrl = (png: Uint8Array): string => { let s = ''; for (let i = 0; i < png.length; i += 0x8000) s += String.fromCharCode(...png.subarray(i, i + 0x8000)); return 'data:image/png;base64,' + btoa(s); };
