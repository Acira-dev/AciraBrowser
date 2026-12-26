// SPDX-License-Identifier: AGPL-3.0-only
// Minimal PNG codec on node:zlib, just enough to annotate a CDP screenshot in the main process without Electron, canvas or
// any dependency: decode 8-bit RGB/RGBA non-interlaced PNGs (what Page.captureScreenshot produces), encode RGBA.

import { deflateSync, inflateSync } from 'node:zlib'

export interface RgbaImage {
  width: number
  height: number
  /** width * height * 4 bytes, RGBA, row-major. */
  data: Uint8Array
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    c = (CRC_TABLE[(c ^ (bytes[i] as number)) & 0xff] as number) ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

/** Decodes an 8-bit, non-interlaced RGB or RGBA PNG. Throws for anything else (callers fall back to an unannotated capture). */
export function decodePng(input: Uint8Array): RgbaImage {
  const buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  for (let i = 0; i < SIGNATURE.length; i++) {
    if (buf[i] !== SIGNATURE[i]) throw new Error('not a PNG')
  }
  let pos = 8
  let width = 0
  let height = 0
  let colorType = -1
  const idat: Buffer[] = []
  while (pos + 8 <= buf.length) {
    const length = buf.readUInt32BE(pos)
    const type = buf.toString('latin1', pos + 4, pos + 8)
    const body = buf.subarray(pos + 8, pos + 8 + length)
    if (type === 'IHDR') {
      width = body.readUInt32BE(0)
      height = body.readUInt32BE(4)
      const bitDepth = body[8]
      colorType = body[9] as number
      const interlace = body[12]
      if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || interlace !== 0) {
        throw new Error(`unsupported PNG (depth ${bitDepth}, color type ${colorType}, interlace ${interlace})`)
      }
    } else if (type === 'IDAT') {
      idat.push(body)
    } else if (type === 'IEND') {
      break
    }
    pos += 12 + length
  }
  if (!width || !height || colorType < 0) throw new Error('PNG without IHDR')
  const channels = colorType === 6 ? 4 : 3
  const stride = width * channels
  const raw = inflateSync(Buffer.concat(idat))
  if (raw.length < (stride + 1) * height) throw new Error('truncated PNG data')

  const rgba = new Uint8Array(width * height * 4)
  let prev = new Uint8Array(stride)
  let cur = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] as number
    const rowStart = y * (stride + 1) + 1
    for (let x = 0; x < stride; x++) {
      const value = raw[rowStart + x] as number
      const left = x >= channels ? (cur[x - channels] as number) : 0
      const up = prev[x] as number
      const upLeft = x >= channels ? (prev[x - channels] as number) : 0
      let out: number
      switch (filter) {
        case 0:
          out = value
          break
        case 1:
          out = value + left
          break
        case 2:
          out = value + up
          break
        case 3:
          out = value + ((left + up) >> 1)
          break
        case 4:
          out = value + paeth(left, up, upLeft)
          break
        default:
          throw new Error(`bad PNG filter ${filter}`)
      }
      cur[x] = out & 0xff
    }
    const base = y * width * 4
    for (let x = 0; x < width; x++) {
      rgba[base + x * 4] = cur[x * channels] as number
      rgba[base + x * 4 + 1] = cur[x * channels + 1] as number
      rgba[base + x * 4 + 2] = cur[x * channels + 2] as number
      rgba[base + x * 4 + 3] = channels === 4 ? (cur[x * channels + 3] as number) : 255
    }
    const swap = prev
    prev = cur
    cur = swap
  }
  return { width, height, data: rgba }
}

function chunk(type: string, body: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + body.length)
  out.writeUInt32BE(body.length, 0)
  out.write(type, 4, 'latin1')
  out.set(body, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length)
  return out
}

/** Encodes RGBA as an 8-bit RGBA PNG (Sub filter, which compresses screenshots much better than none). */
export function encodePng(image: RgbaImage): Buffer {
  const { width, height, data } = image
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1)
    raw[rowStart] = 1 // Sub
    const src = y * stride
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? (data[src + x - 4] as number) : 0
      raw[rowStart + 1 + x] = ((data[src + x] as number) - left) & 0xff
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  return Buffer.concat([Buffer.from(SIGNATURE), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', new Uint8Array(0))])
}
