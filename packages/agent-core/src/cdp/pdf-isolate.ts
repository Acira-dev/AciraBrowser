// SPDX-License-Identifier: AGPL-3.0-only
// Runs the PDF text extractor in a worker thread with a hard timeout, a memory limit and a kill (SEC-A2). The main (Electron) thread only
// ever posts bytes and waits for one message: a pathological PDF can burn CPU and memory in the worker, never in the browser's main
// thread, and when the clock runs out (or the run is stopped) the worker is terminated, not merely abandoned.

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'

export interface IsolatedPdf {
  pages: string[]
  numPages: number
  title?: string
}

export interface IsolateOptions {
  signal?: AbortSignal
  /** Pages whose text is extracted at most (the document's own page count is always reported). */
  maxPages: number
  /** Hard wall-clock limit for the whole parse; the worker is terminated when it passes. */
  timeoutMs: number
  /** Tests: a different worker file (a spinner that never ends, to prove the kill). */
  workerPath?: string
  /** Worker heap limit in MB (default 768). */
  memoryMb?: number
}

declare const __dirname: string | undefined

/** The worker's script: the bundled `agent-core-pdf-worker.cjs` next to agent-core.cjs, or the source `pdf-worker.mjs` in development and tests. */
function workerScript(): { file: string; bundled: boolean } | undefined {
  const dir = typeof __dirname === 'string' ? __dirname : undefined
  const candidates: Array<{ file: string; bundled: boolean }> = []
  if (dir) {
    candidates.push({ file: path.join(dir, 'agent-core-pdf-worker.cjs'), bundled: true })
    candidates.push({ file: path.join(dir, 'pdf-worker.mjs'), bundled: false })
  }
  return candidates.find((c) => existsSync(c.file))
}

/**
 * Extracts per-page text in a worker. Resolves undefined for anything that is not a readable PDF within the limits (timeout, memory, a
 * crash, a stop): never throws, never blocks the caller's thread. `bytes` is TRANSFERRED to the worker (the caller's buffer is detached).
 */
export function extractPdfIsolated(bytes: Uint8Array, opts: IsolateOptions): Promise<IsolatedPdf | undefined> {
  return new Promise((resolve) => {
    if (opts.signal?.aborted) return resolve(undefined)
    const script = opts.workerPath ? { file: opts.workerPath, bundled: opts.workerPath.endsWith('.cjs') } : workerScript()
    if (!script) return resolve(undefined)
    let worker: Worker
    try {
      const workerData = { bytes, maxPages: opts.maxPages }
      const common = {
        workerData,
        transferList: [bytes.buffer as ArrayBuffer],
        resourceLimits: { maxOldGenerationSizeMb: opts.memoryMb ?? 768, maxYoungGenerationSizeMb: 96, stackSizeMb: 4 },
        stdout: false,
        stderr: false,
      }
      // A bundled CJS worker is read as text and evaluated (the file may live inside app.asar, which a Worker cannot open by path);
      // the source .mjs is a plain file path.
      worker = script.bundled ? new Worker(readFileSync(script.file, 'utf8'), { ...common, eval: true }) : new Worker(script.file, common)
    } catch {
      return resolve(undefined)
    }
    let done = false
    const finish = (value: IsolatedPdf | undefined): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      // terminate() is the kill: it stops the thread whatever it is doing (a tight loop included)
      void worker.terminate().catch(() => undefined)
      resolve(value)
    }
    const onAbort = (): void => finish(undefined)
    const timer = setTimeout(() => finish(undefined), opts.timeoutMs)
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    worker.once('message', (m: { ok?: boolean; pages?: unknown; numPages?: unknown; title?: unknown }) => {
      if (m && m.ok === true && Array.isArray(m.pages) && typeof m.numPages === 'number') {
        finish({ pages: m.pages.map((p) => String(p)), numPages: m.numPages, ...(typeof m.title === 'string' ? { title: m.title } : {}) })
      } else finish(undefined)
    })
    worker.once('error', () => finish(undefined))
    worker.once('exit', () => finish(undefined))
  })
}
