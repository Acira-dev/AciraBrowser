// SPDX-License-Identifier: AGPL-3.0-only
// Writes the phone page's home-screen icons (public/icon-192.png, icon-512.png, icon-maskable-512.png, apple-touch-icon.png) with no dependencies: a blue tile
// with a white ring and a dot (the Acira "watching" mark). Run once; the PNGs are committed:  node apps/agent-panel/phone/make-icons.mjs
import { writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))
const out = resolve(here, 'public')

const crcTable = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 }
  return t
})()
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

/** size px square. `maskable`: the mark sits inside the central safe zone (80%) and the tile is full bleed; otherwise the tile has rounded corners. */
function png(size, { maskable = false } = {}) {
  const bg = [0x1a, 0x5f, 0xd0], fg = [0xff, 0xff, 0xff]
  const cx = size / 2, cy = size / 2
  const scale = maskable ? 0.8 : 1
  const ring = size * 0.30 * scale, ringW = size * 0.075 * scale, dot = size * 0.11 * scale
  const radius = maskable ? 0 : size * 0.22
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0 // filter: none
    for (let x = 0; x < size; x++) {
      const px = x + 0.5, py = y + 0.5
      // rounded-corner alpha (anti-aliased by a 1 px ramp)
      let alpha = 255
      if (radius > 0) {
        const dx = Math.max(radius - px, 0, px - (size - radius)), dy = Math.max(radius - py, 0, py - (size - radius))
        const d = Math.hypot(dx, dy) - radius
        alpha = d <= -1 ? 255 : d >= 0 ? 0 : Math.round(255 * (-d))
      }
      const dist = Math.hypot(px - cx, py - cy)
      const onRing = Math.abs(dist - ring) <= ringW / 2
      const onDot = dist <= dot
      const c = onRing || onDot ? fg : bg
      const o = y * (size * 4 + 1) + 1 + x * 4
      raw[o] = c[0]; raw[o + 1] = c[1]; raw[o + 2] = c[2]; raw[o + 3] = alpha
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6 // 8-bit RGBA
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}

writeFileSync(resolve(out, 'icon-192.png'), png(192))
writeFileSync(resolve(out, 'icon-512.png'), png(512))
writeFileSync(resolve(out, 'icon-maskable-512.png'), png(512, { maskable: true }))
writeFileSync(resolve(out, 'apple-touch-icon.png'), png(180, { maskable: true })) // iOS rounds the corners itself
console.log('wrote 4 icons to', out)
