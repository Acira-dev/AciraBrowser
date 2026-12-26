// SPDX-License-Identifier: AGPL-3.0-only
// The PDF text extractor, run in a worker thread (SEC-A2). pdf.js parses a hostile or huge PDF synchronously for as long as it likes; on the
// Electron main thread that would freeze the whole browser (a Promise.race only stops WAITING, the parse goes on). Here it runs in its own
// thread with a memory limit; the caller (pdf-isolate.ts) enforces a hard timeout and terminates the thread.
// Input  (workerData): { bytes: Uint8Array, maxPages: number }
// Output (postMessage): { ok: true, pages: string[], numPages: number, title?: string } | { ok: false }
// Plain ESM JavaScript on purpose: it is bundled to desktop/agent/agent-core-pdf-worker.cjs (scripts/build.mjs) and loaded from source in tests.
import { parentPort, workerData } from 'node:worker_threads'

async function main() {
  const { bytes, maxPages } = workerData
  const unpdf = await import('unpdf')
  // pdf.js takes ownership of the buffer. isEvalSupported:false keeps a hostile PDF's font programs from being compiled with eval / new
  // Function (the class of bug behind CVE-2024-4367); maxImageSize guards a declared giant image.
  const doc = await unpdf.getDocumentProxy(bytes, { maxImageSize: 16777216, isEvalSupported: false })
  const numPages = doc.numPages
  const pages = []
  const last = Math.min(numPages, Math.max(1, maxPages | 0))
  for (let n = 1; n <= last; n++) {
    const content = await (await doc.getPage(n)).getTextContent()
    pages.push(content.items.filter((item) => item.str != null).map((item) => item.str + (item.hasEOL ? '\n' : '')).join(''))
  }
  let title
  try {
    const meta = await unpdf.getMeta(doc)
    const t = meta && meta.info && meta.info.Title
    if (typeof t === 'string' && t.trim()) title = t.trim().slice(0, 200)
  } catch {
    /* metadata is a nicety */
  }
  return { ok: true, pages, numPages, ...(title ? { title } : {}) }
}

main().then(
  (result) => parentPort.postMessage(result),
  () => parentPort.postMessage({ ok: false }),
)
