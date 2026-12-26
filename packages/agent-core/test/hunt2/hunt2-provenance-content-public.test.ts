// SPDX-License-Identifier: AGPL-3.0-only
// Agent review round 2 (19 Dec 2026), area provenance, OPEN-1 (ruled YES by the team): with a cloud model, a PUBLIC page of a government or health site ("summarise the NASA / CDC / GOV.UK / NHS page")
// asked "Let <model> read pages from <site>?" (runtime/content-gate.ts default), and an unattended run had the page withheld. A document PROVEN to be what any anonymous visitor gets (no credential of any kind,
// or a cookie-less twin of the same page) now skips that DEFAULT question. What must not change: a page read with the person's session (old cookies, a saved login, a sign-in this run) still asks; the person's
// own "stays on this computer" mark, an organisation's list and a "Not now" of the task still apply; nothing of such a page ever reaches the model without one of these.
import { afterEach, describe, expect, it } from 'vitest'
import type { ActionFacts, ToolResult } from '../../src/contracts'
import type { SiteFacts } from '../../src/policy/labels'
import { ContentGate, ContentSites, setManagedStayLocal, type ContentReader } from '../../src/runtime/content-gate'
import { HeldStore } from '../../src/runtime/content-held'
import { type Harness, MemStore, makeHarness, realAgentFactory, scriptedModel, sleep } from '../runtime/helpers'

const MARK = 'PUBLIC-AGENCY-FACT-7731'
const GOV = 'https://www.space-fx.gov/missions/artemis'
const BANK = 'https://bank-fx.test/rates'

/** what the browser says about a page no session touched: no cookie, no stored data, no saved login, no HTTP auth, a plain GET load */
const CLEAN: SiteFacts = { cookies: false, storage: false, storedCredential: false, httpAuth: false, clientCert: false, remotePrivate: false, crossSiteRedirect: false, priorClean: true, credentialSubmitted: false, loadedByGet: true, inPage: false }
const OLD_SESSION: SiteFacts = { ...CLEAN, cookies: true, storage: true, firstCookieAt: 0, priorClean: false }

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

async function summarise(url: string, facts: SiteFacts | undefined, o: { reader?: 'cloud' | 'local'; mark?: (h: Harness) => void; chat?: string } = {}) {
  const scripted = scriptedModel([
    { text: 'Reading the page.', toolCalls: [{ name: 'snapshot', args: {} }] },
    { text: 'Done reading.' },
  ])
  const h = makeHarness({
    model: scripted.model,
    agent: realAgentFactory,
    overrides: { contentPolicy: { isLocal: () => o.reader === 'local' }, ...(facts ? { siteFacts: async () => facts } : {}) },
  })
  hs.push(h)
  o.mark?.(h)
  const tab = h.host.addTab(url, { active: true })
  h.world.pageText.set(tab.tabId, `Mission facts for everyone. ${MARK}. Launch window in spring.`)
  const started = await h.rt.send({ chatId: o.chat ?? 'chat-1', text: 'Summarize this page' })
  let asked = 0
  for (let i = 0; i < 150 && h.runObj(started.runId).isLive(); i++) {
    const q = h.rt.approvals.pending(started.runId).find((a) => a.tpl === 'approval.content_site')
    if (q) {
      asked++
      h.rt.answerApproval({ id: q.id, choice: 'deny', via: 'panel' })
    }
    await sleep(10)
  }
  await h.waitFor(() => !h.runObj(started.runId).isLive(), 8000)
  const prompts = scripted.calls.map((c) => JSON.stringify(c.prompt ?? c)).join('\n')
  return { h, asked, reached: prompts.includes(MARK) }
}

describe('OPEN-1: a page proven anonymous is read by a cloud model with no question', () => {
  it('a public government page, nothing of the person held for the site: no question, the model reads it', async () => {
    const r = await summarise(GOV, CLEAN)
    expect(r.asked).toBe(0)
    expect(r.reached).toBe(true)
  })
  it('a public page of a bank, read with no session: the same (it holds nothing of the person)', async () => {
    const r = await summarise(BANK, CLEAN)
    expect(r.asked).toBe(0)
    expect(r.reached).toBe(true)
  })
  it('a model on this computer reads a public government page: the chat does NOT become "holds local-only content"', async () => {
    const r = await summarise(GOV, CLEAN, { reader: 'local', chat: 'chat-local' })
    expect(r.reached).toBe(true)
    expect(new HeldStore(r.h.store, () => 1).get('chat-local')).toBeUndefined()
  })
})

describe('OPEN-1 guard: what must not change', () => {
  it('the same page read with the person\'s old session (a signed-in portal): asked, and after "Not now" nothing reaches the model', async () => {
    const r = await summarise(GOV, OLD_SESSION)
    expect(r.asked).toBe(1)
    expect(r.reached).toBe(false)
  })
  // review review (19 Dec, ruled): a sensitive site accepts only "no cookie, no stored data at all". Cookies that all appeared during the task ('anonymous_this_run') are also what a sign-in that typed nothing leaves.
  it('a bank page whose cookies all appeared during the task (a "Sign in with ..." pop-up that finished by itself): asked', async () => {
    const r = await summarise(BANK, { ...CLEAN, cookies: true, storage: true, firstCookieAt: Date.now() + 60_000, priorClean: true })
    expect(r.asked).toBe(1)
    expect(r.reached).toBe(false)
  })
  it('a government page whose cookies all appeared during the task: asked', async () => {
    const r = await summarise(GOV, { ...CLEAN, cookies: true, storage: false, firstCookieAt: Date.now() + 60_000, priorClean: true })
    expect(r.asked).toBe(1)
    expect(r.reached).toBe(false)
  })
  it('a saved login for the site: asked', async () => {
    const r = await summarise(GOV, { ...CLEAN, storedCredential: true })
    expect(r.asked).toBe(1)
    expect(r.reached).toBe(false)
  })
  it('the browser could not say anything about the site: asked', async () => {
    const r = await summarise(GOV, undefined)
    expect(r.asked).toBe(1)
    expect(r.reached).toBe(false)
  })
  it('the person marked the site "stays on this computer": never sent, no question', async () => {
    const r = await summarise(GOV, CLEAN, { mark: (h) => h.store.repo<{ id: string; decision: string; at: number }>('content_sites').put({ id: 'space-fx.gov', decision: 'local_only', at: 1 }) })
    expect(r.asked).toBe(0)
    expect(r.reached).toBe(false)
  })
  it('an organisation\'s stay-local list: never sent', async () => {
    const undo = setManagedStayLocal((s) => s === 'space-fx.gov')
    try {
      const r = await summarise(GOV, CLEAN)
      expect(r.reached).toBe(false)
    } finally {
      undo()
    }
  })
  it('a local model reading a signed-in portal still marks the chat as holding it', async () => {
    const r = await summarise(GOV, OLD_SESSION, { reader: 'local', chat: 'chat-local-2' })
    expect(new HeldStore(r.h.store, () => 1).get('chat-local-2')?.sites).toContain('space-fx.gov')
  })
})

describe('OPEN-1, the gate on its own', () => {
  const cloud: ContentReader = { local: false, kind: 'model', name: 'anthropic/claude' }
  const facts: ActionFacts = { tool: 'snapshot', kind: 'snapshot', effect: 'read', tabId: 't1', url: GOV, origin: new URL(GOV).origin }
  const ok: ToolResult = { ok: true, delivery: 'done', data: { text: MARK } }
  it('a site in publicSites passes; another site of the same result still asks; a "Not now" of the task wins', async () => {
    const g = new ContentGate(new ContentSites(new MemStore(), () => 1))
    const run = {}
    const asked: string[] = []
    const ask = async (s: string) => (asked.push(s), 'not_now' as const)
    const pass = await g.apply({ run, facts, result: ok, reader: cloud, signal: new AbortController().signal, ask, publicSites: new Set(['space-fx.gov']) })
    expect(pass).toMatchObject({ data: { text: MARK } })
    const other = await g.apply({ run, facts: { ...facts, url: BANK, origin: new URL(BANK).origin }, result: ok, reader: cloud, signal: new AbortController().signal, ask, publicSites: new Set(['space-fx.gov']) })
    expect(other).toMatchObject({ data: { withheld: true } })
    expect(asked).toEqual(['bank-fx.test'])
    g.record(run, 'space-fx.gov', 'not_now')
    const after = await g.apply({ run, facts, result: ok, reader: cloud, signal: new AbortController().signal, ask, publicSites: new Set(['space-fx.gov']) })
    expect(after).toMatchObject({ data: { withheld: true } })
  })
})
