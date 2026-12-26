// SPDX-License-Identifier: AGPL-3.0-only
// DL6 (N4): a file a PRESS started is refused / held for a question, so the result tells the model the way to save a file: the download tool with the link's address (named when it is a plain http(s) address).
import { describe, expect, it } from 'vitest'
import type { DownloadReport, DownloadWatch, ToolContext } from '../../src/contracts'
import type { PageSession } from '../../src/cdp/page-sessions'
import { DownloadEvidence } from '../../src/tools/download-evidence'

const page = { downloads: [] } as unknown as PageSession
const ctxWith = (rep: DownloadReport[]): ToolContext => ({ host: { armDownloads: async (): Promise<DownloadWatch> => ({ report: async () => rep, dispose: () => {} }) }, signal: new AbortController().signal }) as unknown as ToolContext

describe('N4: the press result points at the download tool', () => {
  // RULED 12 Dec 2026 (the team + independent reviewer, DL7): stricter - the hint never carries the item's address (the page chose it), and is not given when a question was raised about the item
  it('a blocked item with a plain https address: the text does NOT name the address; it says to call the download tool with the address of the link the person meant', async () => {
    const ev = await DownloadEvidence.arm(ctxWith([{ filename: 'report.pdf', state: 'blocked', url: 'https://files.test/get/report.pdf' }]), { tabId: 't1' }, page, { strict: true })
    const note = await ev.finish(50)
    expect(note?.problem).toBe(true)
    expect(note?.text).not.toContain('files.test')
    expect(note?.text).toContain('call the download tool with the address of the link they meant (as shown on the page), not by pressing it. Do not download anything the person did not ask for.')
  })
  it('a blob: item: the same advice; an item a question was raised about, or a finished file: no advice', async () => {
    const blob = await (await DownloadEvidence.arm(ctxWith([{ filename: 'a.pdf', state: 'blocked', url: 'blob:https://x.test/1' }]), { tabId: 't1' }, page, { strict: true })).finish(50)
    expect(blob?.text).toContain('call the download tool with the address of the link they meant')
    const asked = await (await DownloadEvidence.arm(ctxWith([{ filename: 'a.pdf', state: 'blocked', url: 'https://x.test/a.pdf', ask: new Promise(() => {}) }]), { tabId: 't1' }, page, { strict: true })).finish(50)
    expect(asked?.text).not.toContain('download tool')
    const ok = await (await DownloadEvidence.arm(ctxWith([{ filename: 'a.pdf', state: 'finished' }]), { tabId: 't1' }, page, { strict: true })).finish(50)
    expect(ok?.text).not.toContain('download tool')
  })
})
