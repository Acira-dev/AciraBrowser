// SPDX-License-Identifier: AGPL-3.0-only
// DL3: a click (the download tool's ref form, or an ordinary act click) that starts a file the browser HELD for a question about it: the step waits for the answer, then on Allow starts the SAME address once more by the
// item's own final address (never presses the control again). A file that cannot be fetched again as a plain GET is not retried blindly: the result says so and the next press uses the pass.
import { describe, expect, it, vi } from 'vitest'
import type { DownloadReport, DownloadWatch, ToolContext } from '../../src/contracts'
import type { PageSession } from '../../src/cdp/page-sessions'
import { DownloadEvidence } from '../../src/tools/download-evidence'

type Answer = 'allowed' | 'denied' | 'timeout' | 'stopped'
const page = { downloads: [] } as unknown as PageSession
function setup(answer: Answer | 'never', url = 'https://cdn.test/final/report.pdf', retry: { ok: boolean; why?: string; filename?: string } = { ok: true, filename: 'report.pdf' }, signal?: AbortSignal) {
  const armed: unknown[] = []
  const downloadUrl = vi.fn(async (_t: string, _u: string, _o?: { noAsk?: boolean }) => (retry.ok ? { ok: true as const, filename: retry.filename } : { ok: false as const, why: retry.why as 'blocked' | 'not_started' }))
  const held: DownloadReport = { filename: 'report.pdf', state: 'blocked', url, ask: answer === 'never' ? new Promise<Answer>(() => {}) : Promise.resolve(answer) }
  const host = {
    armDownloads: async (_t: string, o?: unknown): Promise<DownloadWatch> => (armed.push(o), { report: async () => (armed.length === 1 ? [held] : []), dispose: () => {} }),
    downloadUrl,
  } as unknown as ToolContext['host']
  const ctx = { host, signal: signal ?? new AbortController().signal } as unknown as ToolContext
  return { ctx, downloadUrl, armed }
}
const run = async (s: ReturnType<typeof setup>) => (await DownloadEvidence.arm(s.ctx, { tabId: 't1' }, page, { strict: true, expectUrl: 'https://files.test/get/report.pdf' })).finishResolved(50)

describe('DL3: a click that starts a held file', () => {
  it('Allow: the same download is started ONCE by its own final address (the control is not pressed again), noAsk, and the answer names the file', async () => {
    const s = setup('allowed')
    const note = await run(s)
    expect(s.downloadUrl).toHaveBeenCalledTimes(1)
    expect(s.downloadUrl).toHaveBeenCalledWith('t1', 'https://cdn.test/final/report.pdf', { noAsk: true })
    expect(note?.problem).toBe(false)
    expect(note?.text).toContain('report.pdf')
    expect(s.armed[0]).toEqual({ strict: true, expectUrl: 'https://files.test/get/report.pdf' })
  })
  it('Deny / time-out / Stop: nothing saved, nothing started again, the words are plain', async () => {
    for (const [a, end, words] of [['denied', 'declined', /said no/], ['timeout', 'timed_out', /not answered in time/], ['stopped', 'stopped', /stopped/]] as const) {
      const s = setup(a)
      const note = await run(s)
      expect(s.downloadUrl).not.toHaveBeenCalled()
      expect(note).toMatchObject({ problem: true, end })
      expect(note?.text).toMatch(words)
      expect(note?.text).toMatch(/not saved|nothing was saved/)
    }
  })
  it('Stop by the tool\'s own signal while the card is open', async () => {
    const ac = new AbortController()
    const s = setup('never', undefined, undefined, ac.signal)
    const p = run(s)
    ac.abort()
    expect((await p)?.end).toBe('stopped')
    expect(s.downloadUrl).not.toHaveBeenCalled()
  })
  it('an address that cannot be fetched again as a plain GET (blob:, data:, or a start that never begins) is not retried blindly: "press it again"', async () => {
    const blob = setup('allowed', 'blob:https://files.test/6a1d')
    const n1 = await run(blob)
    expect(blob.downloadUrl).not.toHaveBeenCalled()
    expect(n1?.text).toMatch(/hands that file out only once/)
    expect(n1?.text).toMatch(/press the same control once more/)
    const gone = setup('allowed', undefined, { ok: false, why: 'not_started' })
    const n2 = await run(gone)
    expect(gone.downloadUrl).toHaveBeenCalledTimes(1)
    expect(n2?.text).toMatch(/press the same control once more/)
  })
  it('a file that changed after the answer (the retry is blocked) is refused, with no further card', async () => {
    const s = setup('allowed', undefined, { ok: false, why: 'blocked' })
    const n = await run(s)
    expect(n?.end).toBe('changed')
    expect(s.downloadUrl).toHaveBeenCalledWith('t1', 'https://cdn.test/final/report.pdf', { noAsk: true })
  })
})
