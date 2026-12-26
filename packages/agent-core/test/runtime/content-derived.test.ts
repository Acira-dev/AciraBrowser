// SPDX-License-Identifier: AGPL-3.0-only
// R101 SEC-L1: "content stays on this computer" for what is WRITTEN from pages. The real runtime and the real agent loop against scripted models: a marker that only the stays-local
// page holds must be in NO request a cloud model receives, whatever carries it (a helper's result, a note, a memory, a restarted or continued task, "Tidy memories").
//   hole 1: a local helper read a bank page and returns model-written text to a CLOUD lead
//   hole 2: the state "this chat holds such pages" survives an app restart (the store), a continued task, a fork, a deleted chat
import { afterEach, describe, expect, it } from 'vitest'
import type { Memory, ResolvedProvider } from '../../src/contracts'
import { RunNotes } from '../../src/agent/notes'
import { MemoryService } from '../../src/memory/service'
import { createScriptedModel, type MockStep } from '../../src/providers/mock-model'
import { ContentGate, ContentSites, type ContentReader } from '../../src/runtime/content-gate'
import { HeldStore } from '../../src/runtime/content-held'
import { type Harness, MemStore, makeHarness, realAgentFactory, sleep } from './helpers'

const P = (kind: ResolvedProvider['kind'], model: string, extra: Partial<ResolvedProvider> = {}): ResolvedProvider => ({ id: `${kind}-${model}`, kind, model, apiKey: 'k', ...extra })
const qwen = P('ollama', 'qwen3:14b', { apiKey: undefined })
const sonnet = P('anthropic', 'claude-sonnet-5-5')
const MARK = 'ACCT-4417-SECRET-STATEMENT'
const BANK = 'https://bank-fx.test/statement'
const SHOP = 'https://shop-fx.test/cart'
const cloud: ContentReader = { local: false, kind: 'model', name: 'anthropic/claude-sonnet-5-5' }

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

interface World {
  lead: MockStep[]
  /** The model the chat's run uses when the person did not pick one: a cloud model unless `leadLocal`. */
  leadLocal?: boolean
  helper?: MockStep[]
  /** The connected local model the task can be switched to (no question). */
  local?: MockStep[]
  store?: MemStore
}

function build(w: World) {
  const made: Record<string, ReturnType<typeof createScriptedModel>> = {}
  const get = (id: string, steps: MockStep[]) => (made[id] ??= createScriptedModel({ steps }))
  const h = makeHarness({
    agent: realAgentFactory,
    ...(w.store ? { store: w.store } : {}),
    overrides: {
      contentPolicy: { isLocal: (p) => p.kind === 'ollama', ...(w.local ? { localProvider: () => ({ providerId: 'local-lead', modelId: 'qwen3:14b' }) } : {}) },
      ...(w.helper ? { settings: { helperProviderId: () => 'helper-local' } as never } : {}),
      models: async (_role, providerId) => {
        if (providerId === 'helper-local') return { ok: true, model: get('helper', w.helper ?? []).model as never, provider: { ...qwen, id: 'helper-local', model: 'qwen3:8b' } }
        if (providerId === 'local-lead') return { ok: true, model: get('local', w.local ?? []).model as never, provider: { ...qwen, id: 'local-lead' } }
        return w.leadLocal ? { ok: true, model: get('leadlocal', w.lead).model as never, provider: qwen } : { ok: true, model: get('lead', w.lead).model as never, provider: sonnet }
      },
    },
  })
  hs.push(h)
  // every page of the world holds the marker (the stays-local page is the one that matters)
  h.world.pageText = new (class extends Map<string, string> {
    override get(k: string) {
      return `Statement for the account. ${MARK}. Balance 12,000.`
    }
  })()
  return { h, made }
}

const requests = (m: ReturnType<typeof createScriptedModel> | undefined): string[] => (m?.calls ?? []).map((c) => JSON.stringify(c.prompt ?? c))
const notices = (h: Harness) => h.events.filter((e) => e.type === 'notice').map((e) => (e as unknown as { tpl: string }).tpl)
const questions = (h: Harness) => h.events.filter((e) => e.type === 'approval.requested').map((e) => (e as unknown as { approval: { tpl: string } }).approval.tpl)

/** Answers the per-site question when it is asked (or lets the run end when it never is). */
async function finish(h: Harness, runId: string, answer?: 'always_site' | 'deny' | 'allow_task') {
  const done = h.waitFor(() => !h.runObj(runId).isLive(), 20_000)
  if (answer) {
    for (let i = 0; i < 400 && h.runObj(runId).isLive() && !h.rt.approvals.pending(runId).some((a) => a.tpl === 'approval.content_site'); i++) await sleep(10)
    const q = h.rt.approvals.pending(runId).find((a) => a.tpl === 'approval.content_site')
    if (q) h.rt.answerApproval({ id: q.id, choice: answer, via: 'panel' })
  }
  await done
}

const delegate: MockStep = { text: 'Asking a helper.', toolCalls: [{ name: 'run_parallel', args: { tasks: [{ goal: 'Read the account statement and report the balance.', startUrl: BANK }] } }] }
const helperSteps: MockStep[] = [
  { toolCalls: [{ name: 'tabs', args: { action: 'open', url: BANK } }] },
  { toolCalls: [{ name: 'snapshot', args: {} }] },
  { text: `The balance is 12,000. Reference ${MARK}.` },
]
const TEXT = 'Check my account at bank-fx.test and tell me the balance'

describe('hole 1: a helper on this computer read a stays-local page; its result goes to a CLOUD lead', () => {
  it('a model on this computer is connected: the lead goes on with it, NO question, and the marker is in no cloud request', async () => {
    const { h, made } = build({ lead: [delegate, { text: 'Here is the summary.' }], helper: helperSteps, local: [{ toolCalls: [{ name: 'read_worker_result', args: { helper: 'w1', what: 'answer' } }] }, { text: 'Summary from the local model.' }] })
    const { runId } = await h.rt.send({ chatId: 'c-h1', text: TEXT })
    await finish(h, runId)
    for (const r of requests(made.lead)) expect(r).not.toContain(MARK)
    expect(requests(made.helper).join('\n')).toContain(MARK) // the helper (on this computer) did read the page
    expect(questions(h)).toEqual([]) // zero questions: the local model took over
    expect(notices(h)).toContain('notice.content_local')
    expect(requests(made.local).join('\n')).toContain(MARK) // the local lead may read the helper's result
    expect(h.runObj(runId).state).toBe('done')
  })

  it('no local model to switch to: ONE question; "Not now" withholds the result, the marker is in no cloud request', async () => {
    const { h, made } = build({ lead: [delegate, { text: 'I could not read it.' }], helper: helperSteps })
    const { runId } = await h.rt.send({ chatId: 'c-h2', text: TEXT })
    await finish(h, runId, 'deny')
    for (const r of requests(made.lead)) expect(r).not.toContain(MARK)
    expect(requests(made.lead).join('\n')).toContain('This result is not shown to you') // the fixed sentence took its place
    expect(questions(h).filter((t) => t === 'approval.content_site')).toHaveLength(1)
    expect(notices(h)).toContain('notice.content_local')
  })

  it('"Allow for this site": the lead is handed the result; a saved OK means the next task asks nothing', async () => {
    const { h, made } = build({ lead: [delegate, { text: 'The balance is 12,000.' }], helper: helperSteps })
    const { runId } = await h.rt.send({ chatId: 'c-h3', text: TEXT })
    await finish(h, runId, 'always_site')
    expect(requests(made.lead).join('\n')).toContain(MARK)
    expect(questions(h).filter((t) => t === 'approval.content_site')).toHaveLength(1)
    expect(h.store.repo<{ id: string; decision: string }>('content_sites').get('bank-fx.test')?.decision).toBe('allow_cloud')
  })

  it('an ordinary site: a local helper\'s result reaches the cloud lead with no question and no notice', async () => {
    const shopHelper: MockStep[] = [{ toolCalls: [{ name: 'tabs', args: { action: 'open', url: SHOP } }] }, { toolCalls: [{ name: 'snapshot', args: {} }] }, { text: `Cart total ${MARK}.` }]
    const lead: MockStep[] = [{ text: 'Asking.', toolCalls: [{ name: 'run_parallel', args: { tasks: [{ goal: 'Read the cart.', startUrl: SHOP }] } }] }, { text: 'Done.' }]
    const { h, made } = build({ lead, helper: shopHelper })
    const { runId } = await h.rt.send({ chatId: 'c-h4', text: 'Check my cart at shop-fx.test' })
    await finish(h, runId)
    expect(requests(made.lead).join('\n')).toContain(MARK)
    expect(questions(h)).toEqual([])
    expect(notices(h)).not.toContain('notice.content_local')
  })
})

describe('hole 2: the state survives a restart, a continued task, a fork and a deleted chat', () => {
  /** Run 1: a model on this computer reads the bank page. Then the app restarts: a new runtime on the SAME store. */
  async function afterRestart(second: Omit<World, 'store'>) {
    const store = new MemStore()
    const first = build({ lead: [{ text: 'Reading.', toolCalls: [{ name: 'tabs', args: { action: 'open', url: BANK } }] }, { toolCalls: [{ name: 'snapshot', args: {} }] }, { text: `Balance 12,000 ${MARK}.` }], leadLocal: true, store })
    const r1 = await first.h.rt.send({ chatId: 'c-persist', text: TEXT })
    await finish(first.h, r1.runId)
    expect(requests(first.made.leadlocal).join('\n')).toContain(MARK)
    expect(store.repo<{ id: string; sites: string[] }>('content_held').get('c-persist')?.sites).toEqual(['bank-fx.test']) // stored with the chat
    await first.h.rt.dispose()
    hs = hs.filter((x) => x !== first.h)
    const next = build({ ...second, store })
    return { ...next, store }
  }

  it('restart, continue the chat with a CLOUD model and a local one connected: it goes on locally, no question, the marker is in no cloud request', async () => {
    const { h, made } = await afterRestart({ lead: [{ text: 'cloud answer' }], local: [{ text: 'Continuing locally.' }] })
    const { runId } = await h.rt.send({ chatId: 'c-persist', text: 'Continue please' })
    await finish(h, runId)
    expect(made.lead?.callCount ?? 0).toBe(0)
    expect(requests(made.lead)).toEqual([])
    expect(requests(made.local).join('\n')).toContain(MARK)
    expect(questions(h)).toEqual([])
    expect(h.runObj(runId).state).toBe('done')
  })

  it('restart, continue with a CLOUD model and no local one: ONE question; "Not now" stops with one plain sentence and the cloud model is never called', async () => {
    const { h, made } = await afterRestart({ lead: [{ text: 'cloud answer' }] })
    const { runId } = await h.rt.send({ chatId: 'c-persist', text: 'Continue please' })
    await finish(h, runId, 'deny')
    expect(made.lead?.callCount ?? 0).toBe(0)
    expect(h.runObj(runId).state).toBe('error')
    const stop = h.events.find((e) => e.type === 'notice' && (e as { tpl?: string }).tpl === 'notice.content_stop') as { values?: Record<string, string> } | undefined
    expect(stop?.values?.why).toBe('held')
    expect(questions(h).filter((t) => t === 'approval.content_site')).toHaveLength(1)
  })

  it('restart, continue, "Allow for this site": the cloud model goes on (the person decided) and the row is saved', async () => {
    const { h, made } = await afterRestart({ lead: [{ text: 'cloud answer' }] })
    const { runId } = await h.rt.send({ chatId: 'c-persist', text: 'Continue please' })
    await finish(h, runId, 'always_site')
    expect(made.lead?.callCount).toBeGreaterThanOrEqual(1)
    expect(h.runObj(runId).state).toBe('done')
  })

  it('restart, continue with a model that is on this computer: nothing is asked and nothing changes', async () => {
    const { h, made } = await afterRestart({ lead: [{ text: 'Continuing.' }], leadLocal: true })
    const { runId } = await h.rt.send({ chatId: 'c-persist', text: 'Continue please' })
    await finish(h, runId)
    expect(questions(h)).toEqual([])
    expect(made.leadlocal?.callCount).toBeGreaterThanOrEqual(1)
  })

  it('a different chat is unaffected; an ordinary site never made a chat hold anything', async () => {
    const { h, made } = await afterRestart({ lead: [{ text: 'cloud answer' }] })
    const { runId } = await h.rt.send({ chatId: 'c-other', text: 'Say hello' })
    await finish(h, runId)
    expect(made.lead?.callCount).toBeGreaterThanOrEqual(1)
    expect(questions(h)).toEqual([])
  })

  it('HeldStore: a fork copies it, deleting the chat removes it, a failing store counts as holding (fail closed)', () => {
    const store = new MemStore()
    const held = new HeldStore(store, () => 1)
    held.put('a', ['bank-fx.test'], false)
    held.copy('a', 'b')
    expect(held.get('b')?.sites).toEqual(['bank-fx.test'])
    held.remove('a')
    expect(held.get('a')).toBeUndefined()
    const broken = new HeldStore({ repo: () => { throw new Error('boom') } } as never, () => 1)
    expect(broken.get('x')).toMatchObject({ unknown: true })
  })

  it('ContentGate: a new run of the chat starts with what the chat held; an OK lifts it; no chat id = per run as before', async () => {
    const store = new MemStore()
    const sites = new ContentSites(store, () => 1)
    const held = new HeldStore(store, () => 1)
    const mk = () => new ContentGate(sites, undefined, { held, chatOf: (r) => (r as { chatId?: string }).chatId })
    const run1 = { chatId: 'c1' }
    const g1 = mk()
    await g1.noteLocalRead({ run: run1, facts: { tool: 'snapshot', kind: 'snapshot', effect: 'read', tabId: 't', url: BANK, origin: new URL(BANK).origin }, result: { ok: true, delivery: 'done', data: { text: MARK } } })
    expect(g1.holdsLocalOnly(run1)).toBe(true)
    const g2 = mk() // the app restarted: a new gate, a new run object, the same chat
    const run2 = { chatId: 'c1' }
    expect(g2.holdsLocalOnly(run2)).toBe(true)
    expect(g2.labelsOf(run2, 'root')).toEqual(['bank-fx.test'])
    expect(g2.holdsLocalOnly({ chatId: 'c2' })).toBe(false)
    sites.set('bank-fx.test', 'allow_cloud')
    expect(g2.holdsLocalOnly(run2)).toBe(false)
  })
})

describe('what is written from such a page carries its label (notes, memories, "Tidy memories")', () => {
  it('a note written after a stays-local read is shown to a local reader and replaced by one line for a cloud reader; an OK lifts it', async () => {
    const sites = new ContentSites(new MemStore(), () => 1)
    const gate = new ContentGate(sites)
    const run = {}
    await gate.noteLocalRead({ run, facts: { tool: 'snapshot', kind: 'snapshot', effect: 'read', tabId: 't', url: BANK, origin: new URL(BANK).origin }, result: { ok: true, delivery: 'done', data: {} }, workerId: 'w1' })
    const notes = new RunNotes()
    notes.add(`Balance ${MARK}`, gate.labelsOf(run, 'w1'))
    notes.add('The shop sells it for 5 EUR', gate.labelsOf(run, 'w2')) // another worker, read nothing that stays local
    const forCloud = notes.render((s) => gate.mayReach(run, s, cloud)) ?? ''
    expect(forCloud).not.toContain(MARK)
    expect(forCloud).toContain('5 EUR')
    expect(forCloud).toContain('not shown to you')
    expect(notes.render((s) => gate.mayReach(run, s, { ...cloud, local: true }))).toContain(MARK)
    sites.set('bank-fx.test', 'allow_cloud')
    expect(notes.render((s) => gate.mayReach(run, s, cloud))).toContain(MARK)
  })

  const memory = (labels: string[], structuredCalls: string[]) => {
    const store = new MemStore()
    const svc = new MemoryService({
      store,
      runtime: { emit: () => undefined, chatIdOf: () => 'c1', isSuspicious: () => false, contentLabels: () => labels },
      guard: { checkFlow: () => null, scrub: (t: string) => t } as never,
      structured: (async (req: { prompt: string }) => {
        structuredCalls.push(req.prompt)
        return { ok: true, value: { actions: [] } }
      }) as never,
      modelMaySee: async () => (m: Memory) => !m.localSites?.length,
    } as never)
    return { svc, store }
  }

  it('a memory proposed after a stays-local read keeps the label; "Tidy memories" sends it to no cloud model', async () => {
    const calls: string[] = []
    const { svc } = memory(['bank-fx.test'], calls)
    const p = svc.propose(`My account number is ${MARK}`, { runId: 'r1' })
    svc.answer({ id: p.id, save: true })
    svc.add('I prefer morning flights')
    svc.add('I like window seats')
    expect(svc.list().find((m) => m.text.includes(MARK))?.localSites).toEqual(['bank-fx.test'])
    expect(svc.memoryForPrompt('c1', undefined, () => false)).not.toContain(MARK)
    expect(svc.memoryForPrompt('c1', undefined, () => true)).toContain(MARK)
    const tidy = await svc.tidy.propose()
    expect(calls.join('\n')).not.toContain(MARK)
    expect(calls.join('\n')).toContain('morning flights')
    expect(tidy.note ?? '').toContain('not sent to the AI model')
  })
})
