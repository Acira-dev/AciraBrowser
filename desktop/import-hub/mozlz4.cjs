'use strict'; // SPDX-License-Identifier: AGPL-3.0-only
// Mozilla's "mozlz4" container, used by Firefox and Zen for session files (sessionstore-backups/recovery.jsonlz4, zen-sessions.jsonlz4),
// search.json.mozlz4, bookmark backups ...: the 8 byte magic "mozLz40\0", a uint32 little-endian decompressed size, then ONE LZ4 *block*
// (not the LZ4 frame format). Written from the public LZ4 block format description (lz4/doc/lz4_Block_format.md) and Mozilla's
// toolkit/components/lz4 container description; no third-party code is copied.
//
// Block format, per sequence: token byte (high nibble = literal length, low nibble = match length - 4; a nibble of 15 is continued by extra bytes
// that are added up while they equal 255), the literals, then - unless the block ends after the literals - a uint16 LE match offset (never 0) and the
// match length extension. A match may overlap its own output (offset < length), which is how run-length data is encoded.
//
// decompressMozLz4 is hostile-input safe: every read is bounds-checked, the declared size is capped (default 64 MB) BEFORE anything is allocated, the
// output is exactly the declared size or the data is rejected, and nothing recurses. It throws MozLz4Error (with .code) for bad input;
// tryDecompressMozLz4 is the never-throwing variant that the readers use.

const MAGIC = Buffer.from('mozLz40\0', 'latin1');
const HEADER = MAGIC.length + 4;
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;

class MozLz4Error extends Error {
  constructor(code, message) { super(message || code); this.name = 'MozLz4Error'; this.code = code; }
}

/** Decompresses one LZ4 block `src[start, end)` into exactly `size` bytes. */
function decompressBlock(src, start, end, size) {
  const out = Buffer.allocUnsafe(size);
  let ip = start, op = 0;
  while (ip < end) {
    const token = src[ip++];
    let literals = token >>> 4;
    if (literals === 15) {
      for (;;) {
        if (ip >= end) throw new MozLz4Error('truncated', 'LZ4 literal length runs past the end of the data');
        const extra = src[ip++];
        literals += extra;
        if (literals > size) throw new MozLz4Error('corrupt', 'LZ4 literal length exceeds the declared size');
        if (extra !== 255) break;
      }
    }
    if (literals) {
      if (ip + literals > end) throw new MozLz4Error('truncated', 'LZ4 literals run past the end of the data');
      if (op + literals > size) throw new MozLz4Error('corrupt', 'LZ4 output exceeds the declared size');
      src.copy(out, op, ip, ip + literals);
      ip += literals;
      op += literals;
    }
    if (ip >= end) break; // the last sequence carries literals only
    if (ip + 2 > end) throw new MozLz4Error('truncated', 'LZ4 match offset runs past the end of the data');
    const offset = src[ip] | (src[ip + 1] << 8);
    ip += 2;
    if (offset === 0 || offset > op) throw new MozLz4Error('corrupt', 'LZ4 match offset points before the start of the output');
    let length = token & 15;
    if (length === 15) {
      for (;;) {
        if (ip >= end) throw new MozLz4Error('truncated', 'LZ4 match length runs past the end of the data');
        const extra = src[ip++];
        length += extra;
        if (length > size) throw new MozLz4Error('corrupt', 'LZ4 match length exceeds the declared size');
        if (extra !== 255) break;
      }
    }
    length += 4;
    if (op + length > size) throw new MozLz4Error('corrupt', 'LZ4 output exceeds the declared size');
    for (let from = op - offset, to = op + length; op < to;) out[op++] = out[from++]; // byte by byte: the match may overlap its own output
  }
  if (op !== size) throw new MozLz4Error('corrupt', 'LZ4 output is shorter than the declared size');
  return out;
}

/** Buffer -> Buffer. Throws MozLz4Error (codes: not-mozlz4, too-large, truncated, corrupt). `maxBytes` caps the DECOMPRESSED size. */
function decompressMozLz4(buffer, options = {}) {
  const maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : DEFAULT_MAX_BYTES;
  if (!Buffer.isBuffer(buffer) || buffer.length < HEADER || !buffer.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new MozLz4Error('not-mozlz4', 'Not a mozlz4 file');
  }
  const size = buffer.readUInt32LE(MAGIC.length);
  if (size > maxBytes) throw new MozLz4Error('too-large', 'The decompressed data would be larger than the allowed size');
  if (size === 0) return Buffer.alloc(0);
  return decompressBlock(buffer, HEADER, buffer.length, size);
}

/** Like decompressMozLz4 but returns null instead of throwing. */
function tryDecompressMozLz4(buffer, options) {
  try { return decompressMozLz4(buffer, options); } catch { return null; }
}

/** A small greedy LZ4 block compressor (hash of 4 bytes -> last position). It exists so tests can make real mozlz4 files; it follows the block rules
 *  (a match never starts within the last 12 bytes or ends within the last 5, the last sequence is literals only) so any LZ4 decoder accepts the output. */
function compressMozLz4(input) {
  const src = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const parts = [];
  const header = Buffer.alloc(HEADER);
  MAGIC.copy(header, 0);
  header.writeUInt32LE(src.length, MAGIC.length);
  parts.push(header);
  const len = src.length;
  const table = new Map();
  const lengthBytes = (n) => { const bytes = []; while (n >= 255) { bytes.push(255); n -= 255; } bytes.push(n); return Buffer.from(bytes); };
  const emit = (literalStart, literalEnd, matchOffset, matchLength) => {
    const literals = literalEnd - literalStart;
    const tokenLiterals = Math.min(literals, 15);
    const tokenMatch = matchLength ? Math.min(matchLength - 4, 15) : 0;
    const chunk = [Buffer.from([(tokenLiterals << 4) | tokenMatch])];
    if (literals >= 15) chunk.push(lengthBytes(literals - 15));
    chunk.push(src.subarray(literalStart, literalEnd));
    if (matchLength) {
      chunk.push(Buffer.from([matchOffset & 255, matchOffset >>> 8]));
      if (matchLength - 4 >= 15) chunk.push(lengthBytes(matchLength - 4 - 15));
    }
    parts.push(Buffer.concat(chunk));
  };
  let anchor = 0, ip = 0;
  const matchLimit = len - 12;
  while (ip < matchLimit) {
    const key = src.readUInt32LE(ip);
    const candidate = table.get(key);
    table.set(key, ip);
    if (candidate !== undefined && ip - candidate <= 65535 && src.readUInt32LE(candidate) === key) {
      let matchLength = 4;
      while (ip + matchLength < len - 5 && src[candidate + matchLength] === src[ip + matchLength]) matchLength++;
      emit(anchor, ip, ip - candidate, matchLength);
      ip += matchLength;
      anchor = ip;
    } else ip++;
  }
  emit(anchor, len, 0, 0);
  return Buffer.concat(parts);
}

module.exports = { decompressMozLz4, tryDecompressMozLz4, compressMozLz4, MozLz4Error, MOZLZ4_MAGIC: MAGIC, MOZLZ4_DEFAULT_MAX_BYTES: DEFAULT_MAX_BYTES };
