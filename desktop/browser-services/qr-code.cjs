'use strict';
// A small QR code encoder for the share card (Beta 14.6): byte mode, error correction level M, versions 1 to 40, written from the QR Code specification (ISO/IEC 18004). It draws nothing: it returns the module
// matrix, which the card draws as one SVG path. Checked against the system's own reader (CoreImage's QR detector) for the versions in tests/qr-code.test.cjs, whose pinned hashes are those verified matrices.

/* Level M, versions 1..40 (index 0 unused): error correction codewords per block, and the number of blocks. */
const ECC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28];
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49];

/** All the codewords (data and correction) a version holds. */
function rawCodewords(version) {
  let modules = (16 * version + 128) * version + 64;
  if (version >= 2) { const n = Math.floor(version / 7) + 2; modules -= (25 * n - 10) * n - 55; if (version >= 7) modules -= 36; }
  return Math.floor(modules / 8);
}
const dataCodewords = version => rawCodewords(version) - ECC_PER_BLOCK[version] * BLOCKS[version];

/* GF(256) with the QR polynomial 0x11D. */
function multiply(x, y) { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; } return z & 0xff; }
function generator(degree) {
  const result = new Array(degree).fill(0); result[degree - 1] = 1; let root = 1;
  for (let i = 0; i < degree; i++) { for (let j = 0; j < degree; j++) { result[j] = multiply(result[j], root); if (j + 1 < degree) result[j] ^= result[j + 1]; } root = multiply(root, 2); }
  return result;
}
function remainder(data, divisor) {
  const result = divisor.map(() => 0);
  for (const byte of data) { const factor = byte ^ result.shift(); result.push(0); divisor.forEach((coefficient, i) => { result[i] ^= multiply(coefficient, factor); }); }
  return result;
}

/** Splits the data into the version's blocks, adds each block's correction bytes and interleaves them. */
function interleave(data, version) {
  const count = BLOCKS[version], eccLength = ECC_PER_BLOCK[version], raw = rawCodewords(version), short = count - raw % count, shortData = Math.floor(raw / count) - eccLength, divisor = generator(eccLength), blocks = [];
  for (let i = 0, at = 0; i < count; i++) { const length = shortData + (i < short ? 0 : 1), part = data.slice(at, at + length); at += length; blocks.push({ data: part, ecc: remainder(part, divisor) }); }
  const out = [];
  for (let i = 0; i <= shortData; i++) for (const block of blocks) if (i < block.data.length) out.push(block.data[i]);
  for (let i = 0; i < eccLength; i++) for (const block of blocks) out.push(block.ecc[i]);
  return out;
}

function alignmentPositions(version) {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2, step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2, result = [6];
  for (let at = version * 4 + 10; result.length < count; at -= step) result.splice(1, 0, at);
  return result;
}

const MASKS = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => (x * y) % 2 + (x * y) % 3 === 0, (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0, (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0];

/** The specification's four penalties: the mask with the lowest sum is the easiest to read. */
function penalty(grid) {
  const size = grid.length; let total = 0, dark = 0;
  const line = get => {
    let run = 1; for (let i = 1; i <= size; i++) { if (i < size && get(i) === get(i - 1)) run++; else { if (run >= 5) total += run - 2; run = 1; } }
    const text = Array.from({ length: size }, (_, i) => get(i) ? '1' : '0').join('');
    for (const pattern of ['10111010000', '00001011101']) for (let at = text.indexOf(pattern); at >= 0; at = text.indexOf(pattern, at + 1)) total += 40;
  };
  for (let y = 0; y < size; y++) line(x => grid[y][x]);
  for (let x = 0; x < size; x++) line(y => grid[y][x]);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { if (grid[y][x]) dark++; if (y + 1 < size && x + 1 < size && grid[y][x] === grid[y][x + 1] && grid[y][x] === grid[y + 1][x] && grid[y][x] === grid[y + 1][x + 1]) total += 3; }
  return total + (Math.ceil(Math.abs(dark * 20 - size * size * 10) / (size * size)) - 1) * 10;
}

/** The QR code of `text` (UTF-8 bytes), or null when it is longer than `maxBytes` (a card cannot show a code dense enough to carry it). `rows[y][x]` is true for a dark module. */
function qrCode(text, { maxBytes = 1000 } = {}) {
  const bytes = [...Buffer.from(String(text), 'utf8')];
  if (!bytes.length || bytes.length > maxBytes) return null;
  let version = 1;
  while (version <= 40 && 4 + (version < 10 ? 8 : 16) + bytes.length * 8 > dataCodewords(version) * 8) version++;
  if (version > 40) return null;
  const bits = [], push = (value, length) => { for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  push(4, 4); push(bytes.length, version < 10 ? 8 : 16); for (const byte of bytes) push(byte, 8);
  const capacity = dataCodewords(version) * 8; push(0, Math.min(4, capacity - bits.length)); push(0, (8 - bits.length % 8) % 8);
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) push(pad, 8);
  const data = []; for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((byte, bit) => byte << 1 | bit, 0));
  const codewords = interleave(data, version);

  const size = version * 4 + 17, grid = Array.from({ length: size }, () => new Array(size).fill(false)), fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, dark) => { grid[y][x] = !!dark; fixed[y][x] = true; };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const x = cx + dx, y = cy + dy; if (x >= 0 && x < size && y >= 0 && y < size) { const ring = Math.max(Math.abs(dx), Math.abs(dy)); set(x, y, ring !== 2 && ring !== 4); } }
  const centres = alignmentPositions(version), last = centres.length - 1;
  centres.forEach((cx, i) => centres.forEach((cy, j) => { if (i === 0 && j === 0 || i === 0 && j === last || i === last && j === 0) return; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1); }));
  const format = mask => {
    const value = mask; let rest = value; for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);   // level M's two bits are 00
    const word = ((value << 10) | rest) ^ 0x5412, bit = i => (word >>> i) & 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0);
  if (version >= 7) { let rest = version; for (let i = 0; i < 12; i++) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25); const word = (version << 12) | rest; for (let i = 0; i < 18; i++) { const a = size - 11 + i % 3, b = Math.floor(i / 3), dark = (word >>> i) & 1; set(a, b, dark); set(b, a, dark); } }
  let at = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) for (let j = 0; j < 2; j++) { const x = right - j, y = ((right + 1) & 2) === 0 ? size - 1 - step : step; if (!fixed[y][x] && at < codewords.length * 8) { grid[y][x] = ((codewords[at >>> 3] >>> (7 - (at & 7))) & 1) === 1; at++; } }
  }
  const flip = mask => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y][x] && MASKS[mask](x, y)) grid[y][x] = !grid[y][x]; };
  let best = 0, score = Infinity;
  for (let mask = 0; mask < 8; mask++) { flip(mask); format(mask); const value = penalty(grid); if (value < score) { score = value; best = mask; } flip(mask); }
  flip(best); format(best);
  return { size, version, mask: best, rows: grid.map(row => row.map(dark => dark ? '1' : '0').join('')) };
}

module.exports = { qrCode, rawCodewords, dataCodewords };
