// SPDX-License-Identifier: AGPL-3.0-only
// SEC-A2: PDF parsing runs in a worker thread with a hard timeout and a kill; a pathological PDF can never block the main thread.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test } from 'vitest'
import { extractPdfPages, MAX_PDF_BYTES, MAX_PDF_PAGES } from '../../src/cdp/pdf'
import { extractPdfIsolated } from '../../src/cdp/pdf-isolate'
// @ts-expect-error plain .mjs helper without types
import { buildPdf } from '../fixtures/make-pdfs.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const SPIN = path.join(here, '..', 'fixtures', 'spin-worker.mjs')
const PAPER = new Uint8Array(readFileSync(path.join(here, '..', 'fixtures', 'paper.pdf')))
const tmp: string[] = []
afterEach(() => {
  delete process.env.SPIN_HEARTBEAT
  for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** Largest gap between two ticks of a 5 ms timer on THIS thread while `during` runs: how long the main thread was blocked. */
async function maxBlock<T>(during: () => Promise<T>): Promise<{ value: T; maxGapMs: number }> {
  let last = performance.now()
  let max = 0
  const timer = setInterval(() => {
    const now = performance.now()
    max = Math.max(max, now - last)
    last = now
  }, 5)
  try {
    last = performance.now()
    const value = await during()
    return { value, maxGapMs: Math.max(max, performance.now() - last) }
  } finally {
    clearInterval(timer)
  }
}

describe('PDF text extraction is isolated from the main thread', () => {
  test('a normal PDF still comes out right (through the worker)', async () => {
    const pdf = await extractPdfPages(PAPER)
    expect(pdf?.numPages).toBe(3)
    expect(pdf?.title).toBe('Acira Fixture Paper')
    expect(pdf?.pages[1]).toContain('42.7 percent')
    // the caller's buffer is intact (a copy was handed over, not the shared one)
    expect(PAPER.byteLength).toBeGreaterThan(1000)
  })

  test('a heavy PDF (600 pages of dense text) never blocks the main thread for more than ~100 ms', async () => {
    const lines = Array.from({ length: 70 }, (_, i) => `Line ${i} of dense filler text for the extraction load test, with several words in it`)
    const heavy = new Uint8Array(buildPdf(Array.from({ length: 600 }, () => lines), 'Heavy'))
    const { value, maxGapMs } = await maxBlock(() => extractPdfPages(heavy))
    expect(value?.numPages).toBe(600)
    expect(value?.capped).toBe(true) // more pages than MAX_PDF_PAGES: only the first MAX_PDF_PAGES are read
    expect(value?.pages).toHaveLength(MAX_PDF_PAGES)
    expect(maxGapMs, `main thread blocked for ${Math.round(maxGapMs)} ms`).toBeLessThan(100)
  }, 60_000)

  test('a parser that never ends and never yields is killed at the hard timeout, main stays responsive, and the thread really stops', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'acira-spin-'))
    tmp.push(dir)
    const beat = path.join(dir, 'beat.txt')
    writeFileSync(beat, '0')
    process.env.SPIN_HEARTBEAT = beat
    const started = Date.now()
    const { value, maxGapMs } = await maxBlock(() => extractPdfIsolated(new Uint8Array(PAPER), { workerPath: SPIN, maxPages: 5, timeoutMs: 500 }))
    expect(value).toBeUndefined()
    const took = Date.now() - started
    expect(took).toBeGreaterThanOrEqual(450)
    expect(took).toBeLessThan(2500)
    expect(maxGapMs, `main thread blocked for ${Math.round(maxGapMs)} ms`).toBeLessThan(100)
    // killed: the heartbeat stops advancing
    await new Promise((r) => setTimeout(r, 150))
    const a = Number(readFileSync(beat, 'utf8'))
    expect(a).toBeGreaterThan(0) // it did run
    await new Promise((r) => setTimeout(r, 200))
    expect(Number(readFileSync(beat, 'utf8'))).toBe(a)
    expect(Date.now() - a).toBeGreaterThan(150)
  }, 15_000)

  test('Stop (abort) ends it at once and kills the thread', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'acira-spin-'))
    tmp.push(dir)
    const beat = path.join(dir, 'beat.txt')
    writeFileSync(beat, '0')
    process.env.SPIN_HEARTBEAT = beat
    const ctl = new AbortController()
    setTimeout(() => ctl.abort(), 200)
    const t0 = Date.now()
    const out = await extractPdfIsolated(new Uint8Array(PAPER), { workerPath: SPIN, maxPages: 5, timeoutMs: 30_000, signal: ctl.signal })
    expect(out).toBeUndefined()
    expect(Date.now() - t0).toBeLessThan(1500)
    await new Promise((r) => setTimeout(r, 150))
    const a = readFileSync(beat, 'utf8')
    await new Promise((r) => setTimeout(r, 150))
    expect(readFileSync(beat, 'utf8')).toBe(a)
    // an already-stopped run never starts a thread
    const stopped = new AbortController()
    stopped.abort()
    expect(await extractPdfIsolated(new Uint8Array(PAPER), { workerPath: SPIN, maxPages: 5, timeoutMs: 1000, signal: stopped.signal })).toBeUndefined()
  }, 15_000)

  test('size and page caps: an oversize file is refused without starting a thread; a 450-page file is read up to the page cap', async () => {
    const huge = new Uint8Array(MAX_PDF_BYTES + 1)
    huge.set(new TextEncoder().encode('%PDF-1.7\n'))
    const t0 = performance.now()
    expect(await extractPdfPages(huge)).toBeUndefined()
    expect(performance.now() - t0).toBeLessThan(100)

    const many = new Uint8Array(buildPdf(Array.from({ length: MAX_PDF_PAGES + 50 }, (_, i) => [`page ${i + 1}`]), 'Many'))
    const pdf = await extractPdfPages(many)
    expect(pdf?.numPages).toBe(MAX_PDF_PAGES + 50)
    expect(pdf?.pages).toHaveLength(MAX_PDF_PAGES)
    expect(pdf?.capped).toBe(true)
    expect(pdf?.pages[MAX_PDF_PAGES - 1]).toContain(`page ${MAX_PDF_PAGES}`)
  }, 60_000)

  test('garbage behind a %PDF- header and a crash in the worker are plain "not readable", never an exception', async () => {
    const junk = new Uint8Array(5000)
    junk.set(new TextEncoder().encode('%PDF-1.4\n'))
    for (let i = 9; i < junk.length; i++) junk[i] = (i * 31) & 0xff
    expect(await extractPdfPages(junk)).toBeUndefined()
    expect(await extractPdfIsolated(new Uint8Array(10), { workerPath: path.join(here, 'does-not-exist.mjs'), maxPages: 1, timeoutMs: 1000 })).toBeUndefined()
  }, 30_000)
})
