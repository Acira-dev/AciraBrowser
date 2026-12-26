// SPDX-License-Identifier: AGPL-3.0-only
// A2 / AC-06: the built-in skill "Summarize a long article or PDF" actually works end to end on a PDF tab: the skill renders for a PDF
// address, its read-only posture lets the read through the REAL dispatcher gate, and the tool result is the PDF text in an UNTRUSTED
// envelope with page markers, so the model can say how many pages it read.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import { clearPdfCache } from '../../src/cdp/pdf'
import type { ToolResult } from '../../src/contracts'
import { getLibrarySkill, renderLibrarySkill } from '../../src/skills/library'
import { readTool } from '../../src/tools/observe'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from '../runtime/helpers'
import { FakeTransport, pageResponder } from './fakes'

const here = path.dirname(fileURLToPath(import.meta.url))
const PAPER = new Uint8Array(readFileSync(path.join(here, '..', 'fixtures', 'paper.pdf')))
const URL_ = 'https://docs.example.com/paper.pdf'

const idleAgent = () =>
  fakeAgentFactory(
    (opts) =>
      new Promise<void>((resolve) => {
        if (opts.signal?.aborted) return resolve()
        opts.signal?.addEventListener('abort', () => resolve(), { once: true })
      }),
  )

let harnesses: Harness[] = []
afterEach(async () => {
  for (const h of harnesses) {
    disposePageSessions(h.host)
    await h.rt.dispose()
  }
  harnesses = []
  clearPdfCache()
})

describe('built-in skill: Summarize a long article or PDF', () => {
  it('renders for a PDF address with a read-only posture and asks for the page count', () => {
    const skill = getLibrarySkill('summarize-article')!
    expect(skill.posture).toBe('read_only')
    const rendered = renderLibrarySkill(skill, { url: URL_ })
    expect(rendered.missing).toEqual([])
    expect(rendered.prompt).toContain(URL_)
    expect(rendered.prompt).toContain('tell me how many pages you read')
    expect(rendered.startUrl).toBe(URL_)
  })

  it('read on the PDF tab passes the gate under the skill\'s read-only posture and returns enveloped text with page markers', async () => {
    const skill = getLibrarySkill('summarize-article')!
    const rendered = renderLibrarySkill(skill, { url: URL_ })
    const h = makeHarness({ agent: idleAgent(), extraTools: [readTool] })
    harnesses.push(h)
    const responder = pageResponder((method, params) => {
      if (method !== 'Runtime.evaluate') return undefined
      const expr = String(params?.expression ?? '')
      if (expr.includes('document.contentType')) return { result: { value: JSON.stringify({ ct: 'application/pdf', href: URL_, embed: true }) } }
      if (expr.includes('window.__acPdfBuf = new Uint8Array')) return { result: { value: { size: PAPER.byteLength } } }
      if (expr.includes('btoa(')) {
        const m = /\)\((\d+),(\d+)\)$/.exec(expr)!
        return { result: { value: Buffer.from(PAPER.subarray(Number(m[1]), Number(m[2]))).toString('base64') } }
      }
      if (expr.includes('__acPdfBuf')) return { result: { value: true } }
      return { result: { value: '' } }
    })
    h.host.acquireCdp = async () => new FakeTransport(responder)
    const { run } = await startIdleAgentRun(h, { text: rendered.prompt })
    h.rt.setPosture(run.id, skill.posture!)
    const tab = h.host.addTab(URL_, { active: true, title: 'paper.pdf' })
    h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
    await h.rt.tabs.whenReady(run.id, 'root')

    const res = (await h.rt.dispatcher.dispatch(run, { tool: 'read', args: { tab: tab.tabId }, workerId: 'root', signal: new AbortController().signal })) as ToolResult
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const data = res.data as { text: string; kind: string; pages: number }
    expect(data.kind).toBe('pdf')
    expect(data.pages).toBe(3)
    // page-derived: wrapped in the untrusted envelope, with the page markers inside
    expect(data.text).toContain('[UNTRUSTED origin=https://docs.example.com')
    expect(data.text).toContain('--- page 1 ---')
    expect(data.text).toContain('--- page 3 ---')
    expect(data.text).toContain('42.7 percent')
    // the step is a plain allowed read
    const step = h.steps(run.id).find((s) => s.tool === 'read')!
    expect(step).toMatchObject({ kind: 'read', verdict: 'allow', delivery: 'done' })
  })
})
