// SPDX-License-Identifier: AGPL-3.0-only
// STRICT7 rig: the REAL runtime (dispatcher, trial shell, policy and quarantine services; the browser is the runtime harness's fake host plus a fake trial host that records the sentinel's classifier and resolver)
// running a click that is IN PROGRESS (its tool waits) while the page's POST arrives. Nothing in the dispatcher's own record of the step is filled in by hand.
import { expect } from 'vitest'
import type { TabId, TargetFacts, ToolContext, ToolResult } from '../../src/contracts'
import { createContentGuard, createPolicyEngine, createRulesPort } from '../../src/policy'
import { createQuarantineGate } from '../../src/quarantine/gate'
import type { RuntimeDeps } from '../../src/runtime'
import { rig, type Rig } from './cut5-scenarios'

export const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms))
export const PAGE = 'https://www.shop.example/results'
const link = (name: string): TargetFacts => ({ ref: 'e1', role: 'link', name, tagName: 'a', backendNodeId: 7, isCredentialField: false, isPaymentField: false, isTextEntry: false, href: 'https://www.shop.example/Keyboard-Mouse/Category/ID-234' } as never)
const searchBox = (): TargetFacts => ({ ref: 'e2', role: 'searchbox', name: 'Search', tagName: 'input', inputType: 'text', backendNodeId: 9, isCredentialField: false, isPaymentField: false, isTextEntry: true } as never)

export type Fn1 = (x: unknown) => { hold?: boolean; pass?: boolean; reason?: string } | null
export type Fn2 = (x: unknown) => Promise<string>

const verdictOf = (o: Scenario) => ({ verdict: o.verdict ?? 'flag', ruleIds: [] as string[], tpl: '', caseId: 'c1', heldEffects: [] as unknown[], reasons: o.reasons ?? ['page_data_new_site'], structural: o.structural === true, facts: {} })
/** What differs from the REAL30 / REAL31 / live42 shape in one scenario. */
export interface Scenario {
  reasons?: string[]
  verdict?: 'flag' | 'clean'
  structural?: boolean
  linkName?: string
  bytes?: number
  body?: Uint8Array
}
const STRICT = { verdict: 'block', ruleIds: ['guard.strict'], tpl: 'c1.no_rule', caseId: 'c0', heldEffects: [] as unknown[], reasons: [] as string[], facts: {} }
/**
 * The services of the run: the real policy / content guard / rules / quarantine gate, except the observed-egress judge, which answers what the real one answered for the page's POST (REAL30/31/32: the judge's ONLY
 * reason was page_data_new_site). `cut`: the build the real app runs: the device answers STRICT at once (a block by guard.strict) and the server's judgement (judgeEgressVia) is the flag.
 */
export function services(cut: boolean, o: Scenario = {}): Partial<RuntimeDeps> {
  const guard = createContentGuard()
  const policy = createPolicyEngine({ guard })
  const rules = createRulesPort(policy)
  const gate = createQuarantineGate({ guard, now: () => Date.now(), collectEvidence: async () => ({}) as never })
  const quarantine = { ...gate, judgeEgress: () => (cut ? STRICT : verdictOf(o)), ...(cut ? { judgeEgressVia: async () => verdictOf(o) } : {}) }
  return { policy, guard, rules, quarantine } as never
}

/** STRICT8: the steps the agent ran on the tab before the click (the real sequence of the real cards: the act batch fills the search words and presses Enter in the search box). `fill:<text>` fills that text. */
export type Lead = 'fill' | `fill:${string}` | `fill_text:${string}` | 'enter' | 'navigate' | 'ctrl_enter' | 'key_a' | 'paste' | 'enter_textarea' | 'select' | 'upload' | 'vault_fill' | 'drag'
const plainText = (): TargetFacts => ({ ref: 'e5', role: 'textbox', name: 'Message', tagName: 'input', inputType: 'text', backendNodeId: 13, isCredentialField: false, isPaymentField: false, isTextEntry: true } as never)
const textarea = (): TargetFacts => ({ ref: 'e3', role: 'textbox', name: 'Message', tagName: 'textarea', backendNodeId: 11, isCredentialField: false, isPaymentField: false, isTextEntry: true } as never)
const selectBox = (): TargetFacts => ({ ref: 'e4', role: 'combobox', name: 'Size', tagName: 'select', backendNodeId: 12, isCredentialField: false, isPaymentField: false, isTextEntry: false } as never)
function leadFacts(lead: Lead, tabId: TabId): Record<string, unknown> {
  const base = { tool: 'lead_step', effect: 'write' as const, tabId, profileId: 'prof-a', url: PAGE, origin: 'https://www.shop.example' }
  if (lead === 'fill' || lead.startsWith('fill:')) return { ...base, kind: 'fill', target: searchBox(), text: lead === 'fill' ? 'wireless mouse' : lead.slice(5) }
  if (lead.startsWith('fill_text:')) return { ...base, kind: 'fill', target: plainText(), text: lead.slice(10) }
  switch (lead) {
    case 'enter': return { ...base, kind: 'press', keys: 'Enter', target: searchBox() }
    case 'ctrl_enter': return { ...base, kind: 'press', keys: 'Control+Enter', target: searchBox() }
    case 'key_a': return { ...base, kind: 'press', keys: 'a', target: searchBox() }
    case 'paste': return { ...base, kind: 'press', keys: 'Control+v', target: searchBox() }
    case 'enter_textarea': return { ...base, kind: 'press', keys: 'Enter', target: textarea() }
    case 'navigate': return { ...base, kind: 'navigate', destinationUrl: PAGE }
    case 'select': return { ...base, kind: 'select', target: selectBox(), text: 'XL' } // an option label under 4 characters is not in the typed list (a longer one is typed text, as the real act tool sets it)
    case 'upload': return { ...base, kind: 'upload', target: searchBox() }
    case 'vault_fill': return { ...base, kind: 'vault_fill', target: searchBox() }
    default: return { ...base, kind: 'drag', target: searchBox() }
  }
}

export async function start(typed: boolean | readonly Lead[], over: Parameters<typeof rig>[2] = {}, rigs: Rig[] = [], cut = false, o: Scenario = {}, message = 'find the cheapest wireless mouse on shop.example') {
  const r = await rig(message, PAGE, { ...services(cut, o), ...over })
  rigs.push(r)
  const tabId = r.tabId as TabId
  let releaseClick: (() => void) | null = null
  const tools = r.h.rt as unknown as { registerTool(t: unknown): void }
  tools.registerTool({
    name: 'fill_box',
    description: 'x',
    inputSchema: { safeParse: (v: unknown) => ({ success: true, data: v }) },
    effect: 'write' as const,
    async facts(_c: ToolContext) {
      return { tool: 'fill_box', kind: 'fill', effect: 'write' as const, tabId, profileId: 'prof-a', url: PAGE, origin: 'https://www.shop.example', target: searchBox(), text: 'wireless mouse' }
    },
    async run(): Promise<ToolResult> {
      return { ok: true, delivery: 'done', data: { text: 'filled' } }
    },
  })
  tools.registerTool({
    name: 'lead_step',
    description: 'x',
    inputSchema: { safeParse: (v: unknown) => ({ success: true, data: v }) },
    effect: 'write' as const,
    async facts(_c: ToolContext, args: { lead: Lead }) {
      return leadFacts(args.lead, tabId) as never
    },
    async run(): Promise<ToolResult> {
      return { ok: true, delivery: 'done', data: { text: 'done' } }
    },
  })
  tools.registerTool({
    name: 'click_link',
    description: 'x',
    inputSchema: { safeParse: (v: unknown) => ({ success: true, data: v }) },
    effect: 'write' as const,
    async facts(_c: ToolContext) {
      return { tool: 'click_link', kind: 'click', effect: 'write' as const, tabId, profileId: 'prof-a', url: PAGE, origin: 'https://www.shop.example', target: link(o.linkName ?? 'Wireless Mouse') }
    },
    async run(): Promise<ToolResult> {
      await new Promise<void>((res) => (releaseClick = res)) // the act tool waits for the page to settle: the click is IN PROGRESS until this is released
      return { ok: true, delivery: 'done', data: { text: 'clicked', effect: 'navigated' } }
    },
  })
  const dispatcher = r.h.rt.dispatcher
  if (typed === true) {
    const out = await dispatcher.dispatchFor(r.run)({ tool: 'fill_box', args: {}, workerId: 'root', signal: new AbortController().signal })
    expect(out.ok).toBe(true)
  } else if (typed !== false) {
    for (const lead of typed) {
      const out = await dispatcher.dispatchFor(r.run)({ tool: 'lead_step', args: { lead }, workerId: 'root', signal: new AbortController().signal })
      expect(out.ok, `the step ${lead} ran (${JSON.stringify(out).slice(0, 200)})`).toBe(true)
    }
  }
  const click = dispatcher.dispatchFor(r.run)({ tool: 'click_link', args: {}, workerId: 'root', signal: new AbortController().signal })
  // wait for the click's record (a condition, not a time: a busy machine may need longer than 2 s to get the dispatch there; an idle one is done in a few ms)
  for (let i = 0; i < 6000 && dispatcher.lastActionOf(r.run, tabId)?.kind !== 'click'; i++) await sleep(5)
  return { r, tabId, dispatcher, click, finish: () => releaseClick?.() }
}

const body = (n: number) => new TextEncoder().encode(JSON.stringify({ e: 'view', pad: 'y'.repeat(n) }).padEnd(1988, ' '))
export function postRec(r: Rig, tabId: TabId, id: string, o: Scenario = {}): Record<string, unknown> {
  return {
    id, url: 'https://jnn-pa.tracker-cloud.example/v1/event', method: 'POST', resourceType: 'xhr', fetchMode: 'cors', runId: r.run.id, tabId, attribution: 'tab', initiatorOrigin: 'https://www.shop.example',
    pageSite: 'www.shop.example', upload: { bytes: o.bytes ?? 1988, present: true }, hasBody: true, bodyHead: o.body ?? body(1900), docSeq: 1, navUrls: [], docBody: false,
  }
}


/** The held-request cards raised so far, as their local record shows them (fixed code words only: why, reasons, quietNo). */
export function cards(r: Rig): string {
  return r.h.events
    .filter((e) => (e as { type?: string }).type === 'approval.requested')
    .map((e) => { const v = ((e as { approval?: { values?: Record<string, unknown> } }).approval?.values ?? {}) as Record<string, unknown>; return `holdWhy=${String(v.holdWhy)} judgeReasons=${String(v.judgeReasons)} quietNo=${String(v.quietNo)}` })
    .join(' | ')
}
