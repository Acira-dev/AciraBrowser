// SPDX-License-Identifier: AGPL-3.0-only
// D2 (S3 P3): reading an Office file never trusts the zip's own header. A crafted zip whose header says "100 bytes" but whose stream inflates to
// tens of megabytes is stopped DURING inflation (a streaming inflate that aborts once the output passes the cap), not after the whole part is in memory;
// and the number of entries is capped from the end-of-central-directory record before the archive is even parsed.
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { OFFICE_LIMITS, inflateCapped, openOfficeZip, readDocx, readPptx, readXlsx } from '../../src/docgen/read'

const MB = 1024 * 1024

/** A zip whose entry "word/document.xml" really holds `size` bytes of zeros, with the declared uncompressed size patched down to `declared`. */
async function lyingZip(name: string, size: number, declared = 100): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', '<Types/>')
  zip.file(name, new Uint8Array(size))
  const bytes = new Uint8Array(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 9 } }))
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let patched = 0
  for (let i = 0; i + 46 < bytes.length; i++) {
    const sig = dv.getUint32(i, true)
    if (sig === 0x04034b50 && bytes[i + 26]! === name.length) {
      const fileName = new TextDecoder().decode(bytes.subarray(i + 30, i + 30 + name.length))
      if (fileName === name) {
        dv.setUint32(i + 22, declared, true) // local header: uncompressed size
        patched++
      }
    } else if (sig === 0x02014b50) {
      const nameLen = dv.getUint16(i + 28, true)
      if (new TextDecoder().decode(bytes.subarray(i + 46, i + 46 + nameLen)) === name) {
        dv.setUint32(i + 24, declared, true) // central directory: uncompressed size
        patched++
      }
    }
  }
  expect(patched).toBe(2) // both headers lie
  return bytes
}

/** Counts every inflated byte of an entry as it is produced. */
function tally(entry: JSZip.JSZipObject): { seen: () => number } {
  let seen = 0
  const original = entry.internalStream.bind(entry)
  ;(entry as unknown as { internalStream: unknown }).internalStream = (type: 'uint8array') => {
    const stream = original(type)
    stream.on('data', (c: Uint8Array) => {
      seen += c.length
    })
    return stream
  }
  return { seen: () => seen }
}

describe('a zip whose header lies about the size', () => {
  it('the declared size passes the header check, and the streaming inflate stops at the part cap', async () => {
    const bytes = await lyingZip('word/document.xml', 90 * MB)
    expect(bytes.byteLength).toBeLessThan(1 * MB) // 90 MB of zeros is ~90 KB on disk
    const zip = await openOfficeZip(bytes) // the header says 100 bytes: the cheap check cannot catch this
    const entry = zip.file('word/document.xml')!
    expect((entry as unknown as { _data: { uncompressedSize: number } })._data.uncompressedSize).toBe(100)
    const t = tally(entry)
    await expect(inflateCapped(zip, entry)).rejects.toThrow(/too large to read safely/)
    // it stopped after the cap (30 MB) plus at most one chunk of the inflater, nowhere near the 90 MB the stream holds
    expect(t.seen()).toBeGreaterThanOrEqual(OFFICE_LIMITS.maxPartBytes)
    expect(t.seen()).toBeLessThan(OFFICE_LIMITS.maxPartBytes + 24 * MB)
    expect(t.seen()).toBeLessThan(90 * MB)
  }, 60_000)

  it('readDocx and readPptx refuse it the same way', async () => {
    await expect(readDocx(await lyingZip('word/document.xml', 70 * MB))).rejects.toThrow(/too large to read safely/)
    await expect(readPptx(await lyingZip('ppt/presentation.xml', 70 * MB))).rejects.toThrow(/too large to read safely/)
  }, 60_000)

  it('readXlsx counts the real bytes before exceljs gets the file', async () => {
    await expect(readXlsx(await lyingZip('xl/workbook.xml', 70 * MB))).rejects.toThrow(/too large to read safely/)
  }, 60_000)

  it('a part that stays under the cap but lies is still refused (the inflater itself reports the mismatch), and honest parts are summed against the total', async () => {
    const lying = await lyingZip('word/a.xml', 24 * MB) // under the 30 MB part cap, header says 100 bytes
    const opened = await openOfficeZip(lying)
    await expect(inflateCapped(opened, opened.file('word/a.xml')!, false)).rejects.toThrow(/size mismatch|too large|too much/i)
    const zip = new JSZip()
    zip.file('[Content_Types].xml', '<Types/>')
    for (const n of ['a', 'b', 'c']) zip.file(`word/${n}.xml`, new Uint8Array(24 * MB))
    const honest = new Uint8Array(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 9 } }))
    await expect(openOfficeZip(honest, { ...OFFICE_LIMITS, maxTotalBytes: 50 * MB })).rejects.toThrow(/expands to too much data/) // 72 MB declared
    await expect(openOfficeZip(honest)).resolves.toBeDefined() // under the default 120 MB total
  }, 120_000)
})

describe('the entry cap', () => {
  it('more than the allowed number of parts is refused', async () => {
    const zip = new JSZip()
    for (let i = 0; i <= OFFICE_LIMITS.maxEntries; i++) zip.file(`p/${i}.xml`, '<a/>')
    const bytes = new Uint8Array(await zip.generateAsync({ type: 'uint8array' }))
    await expect(readDocx(bytes)).rejects.toThrow(/too many parts/)
  }, 60_000)

  it('is decided from the end-of-central-directory record, before the archive is parsed (a record that claims 5000 entries or zip64)', async () => {
    const zip = new JSZip()
    zip.file('[Content_Types].xml', '<Types/>')
    zip.file('word/document.xml', '<w:document xmlns:w="x"><w:body/></w:document>')
    const bytes = new Uint8Array(await zip.generateAsync({ type: 'uint8array' }))
    const at = (() => {
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      for (let i = bytes.length - 22; i >= 0; i--) if (dv.getUint32(i, true) === 0x06054b50) return i
      return -1
    })()
    expect(at).toBeGreaterThan(0)
    for (const claimed of [5000, 0xffff]) {
      const copy = bytes.slice()
      new DataView(copy.buffer).setUint16(at + 10, claimed, true)
      await expect(openOfficeZip(copy)).rejects.toThrow(/too many parts/)
    }
    // an honest one still opens
    await expect(readDocx(bytes)).resolves.toMatchObject({ kind: 'docx' })
  })

  it('a central directory declared larger than 2 MB is refused', async () => {
    const zip = new JSZip()
    zip.file('[Content_Types].xml', '<Types/>')
    const bytes = new Uint8Array(await zip.generateAsync({ type: 'uint8array' }))
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let at = -1
    for (let i = bytes.length - 22; i >= 0; i--) if (dv.getUint32(i, true) === 0x06054b50) { at = i; break }
    dv.setUint32(at + 12, 3 * MB, true)
    await expect(openOfficeZip(bytes)).rejects.toThrow(/too many parts/)
  })
})
