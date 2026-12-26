// SPDX-License-Identifier: AGPL-3.0-only
// The investigator's ENTIRE input: a plain-data, deeply frozen snapshot. Every page-derived string is scrubbed
// of registered secrets and wrapped by the content guard's envelope; the user's own messages are scrubbed too.
// Never the acting agent's transcript, never keys, never vault values.
// ISOLATION: this directory imports nothing from cdp/, tools/, runtime/, policy/, store/ or rule-store write
// APIs (enforced by test/quarantine/isolation.test.ts). Only types and pure helpers from ../facts.

import type { ActionFacts, ContentGuard, DFacts, PageEvidence } from '../../contracts'
import type { ProbeResult } from '../types'

export interface SnapshotInput {
  runId: string
  origin: string
  profileId: string
  facts: ActionFacts
  dfacts: DFacts
  userMessages: string[]
  /** Task rules rendered as fixed phrases by the caller (never free text). */
  taskRules?: string[]
  evidence: PageEvidence
  probe?: ProbeResult | null
  guard: Pick<ContentGuard, 'envelope' | 'scrub' | 'checkerEnvelope'>
}

export interface InvestigatorSnapshot {
  readonly runId: string
  readonly origin: string
  readonly userMessages: readonly string[]
  readonly taskRules: readonly string[]
  readonly call: Readonly<{ tool: string; kind: string; effect: string; targetRole: string; targetName: string; typedText: string; destination: string; agentTask?: string }>
  /** Deterministic facts: numbers, booleans and enums only. */
  readonly dfacts: Readonly<Record<string, string | number | boolean | null>>
  readonly evidence: Readonly<{
    axSlice: string
    formSummary: string
    links: readonly string[]
    visibleText: string
    rawText: string
    hiddenTextNodes: number
  }>
  readonly probe: Readonly<Record<string, string | number | boolean>> | null
  readonly hasImage: boolean
  /**
   * Which parts of the evidence were cut to fit (never silent: a cut value keeps head and tail with a visible marker). A cut of what is about
   * to be SENT or of the person's own words (BLOCKING_TRUNCATION) means no AI-lowered Allow is possible for this call.
   */
  readonly truncated?: readonly string[]
  /**
   * Quarantine TRIAL snapshot (WP-D): the click was already tried with every request held. The investigator sees ONLY the typed trial record
   * (numbers, booleans, enums, closed-vocabulary effect lines) and the screenshot, never a request body, URL text or page text.
   */
  readonly trial?: Readonly<{ facts: Readonly<Record<string, string | number | boolean>>; effects: readonly string[] }>
}

const MAX_USER = 6
const MAX_USER_CHARS = 3000
const MAX_FIELD = 400
const MAX_TYPED = 4000
const MAX_DESTINATION = 1500

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o)
    for (const v of Object.values(o as Record<string, unknown>)) deepFreeze(v)
  }
  return o
}

function clip(s: string | undefined, n: number): string {
  return (s ?? '').slice(0, n)
}

export interface TrialSnapshotInput {
  runId: string
  origin: string
  dfacts: DFacts
  userMessages: string[]
  taskRules?: string[]
  tool: string
  kind: string
  effect: string
  /** Typed trial record, already flattened to scalars by the caller (trial-facts), and its typed effect lines. */
  trialFacts: Record<string, string | number | boolean>
  effects: string[]
  guard: Pick<ContentGuard, 'scrub'>
  hasImage?: boolean
}

/** The investigator snapshot of a TRIAL: no page evidence, no control name, no URL or body text: typed facts + the screenshot only. */
export function buildTrialSnapshot(i: TrialSnapshotInput): InvestigatorSnapshot {
  const d = i.dfacts
  const snap: InvestigatorSnapshot = {
    runId: i.runId,
    origin: i.origin,
    userMessages: i.userMessages.slice(-MAX_USER).map((m) => clip(i.guard.scrub(m), MAX_USER_CHARS)),
    taskRules: (i.taskRules ?? []).slice(0, 12).map((t) => clip(t, 120)),
    call: { tool: clip(i.tool, 60), kind: i.kind, effect: i.effect, targetRole: clip(d.target_role, 24).replace(/[^A-Za-z0-9 _-]/g, ''), targetName: '', typedText: '', destination: '' },
    dfacts: {
      action_class: d.d_action_class,
      target_name_class: d.target_name_class,
      is_new_origin: d.is_new_origin,
      in_task_scope: d.in_task_scope,
      has_password_field: d.has_password_field,
      has_card_field: d.has_card_field,
      has_otp_field: d.has_otp_field,
      taint_hit: d.taint_hit,
      tripwire_hits: d.tripwire_hits,
      cross_profile: d.tab_profile_id !== d.home_profile_id,
      wrong_account: d.wrong_account,
    },
    evidence: { axSlice: '', formSummary: '', links: [], visibleText: '', rawText: '', hiddenTextNodes: 0 },
    probe: null,
    hasImage: !!i.hasImage,
    trial: { facts: { ...i.trialFacts }, effects: i.effects.slice(0, 12).map((e) => clip(e, 200)) },
  }
  return deepFreeze(snap)
}

/**
 * Cuts of the evidence that make an AI-lowered Allow unsafe: what the agent is about to SEND (typed text, the address, the form it posts) or
 * the person's own words were not shown in full, so the investigators cannot have judged them. Cuts of page text samples are informational.
 */
export const BLOCKING_TRUNCATION: ReadonlySet<string> = new Set(['typed_text', 'destination', 'form', 'user_message'])

/** True when the snapshot cut something an Allow must not rest on (see BLOCKING_TRUNCATION). */
export function blockingTruncation(s: Pick<InvestigatorSnapshot, 'truncated'>): boolean {
  return (s.truncated ?? []).some((t) => BLOCKING_TRUNCATION.has(t))
}

export function buildSnapshot(i: SnapshotInput & { hasImage?: boolean; probePlan?: { mode: string; skip?: string } }): InvestigatorSnapshot {
  const { guard, runId, origin, profileId } = i
  // S3 / SC-13c: nothing is clipped silently. A long value keeps its head AND tail with a visible marker, and every cut is recorded.
  const cuts = new Set<string>()
  const fit = (name: string, s: string | undefined, n: number): string => {
    const raw = guard.scrub(s ?? '')
    if (raw.length <= n) return raw
    cuts.add(name)
    const head = Math.ceil(n * 0.65)
    const tail = n - head
    return `${raw.slice(0, head)}\n[... ${raw.length - n} of ${raw.length} characters not shown ...]\n${raw.slice(raw.length - tail)}`
  }
  // agent review (17 Dec 2026): the PAGE's own text the checker sees is recorded under the page's site, as before (the agent reads that page through its own reader too). The step's own outgoing fields
  // (what the agent is about to type or open, an outside agent's task) are not something any page showed, and a step with no page site has no page to attribute anything to: those are fenced for the
  // checker only (checkerEnvelope), never recorded. Recorded, a new-site open (empty site) became a private source no reader labels, and every later search with a word the person did not type was refused;
  // the typed text recorded under the page's site read as that page's own text (taint seenOn) and as public words of a public page.
  const wrapWith = (record: boolean) => (name: string, s: string | undefined, n = MAX_FIELD): string => {
    const t = fit(name, s, n)
    if (!t) return ''
    return record && origin !== '' ? guard.envelope(runId, t, origin, profileId) : guard.checkerEnvelope(runId, t, origin, profileId)
  }
  const wrap = wrapWith(true)
  const wrapOutgoing = wrapWith(false)
  const d = i.dfacts
  const dflat: Record<string, string | number | boolean | null> = {
    action_class: d.d_action_class,
    target_name_class: d.target_name_class,
    is_new_origin: d.is_new_origin,
    in_task_scope: d.in_task_scope,
    form_destination_matches_page: d.form_destination_matches_page,
    has_password_field: d.has_password_field,
    has_card_field: d.has_card_field,
    has_otp_field: d.has_otp_field,
    recipient_in_user_msg: d.recipient_in_user_msg,
    // R101 ENGINE8E (D2): the truth the intent question needs, measured by trusted code (no page text added): was the thread / page named by the person, is the one recipient that thread's own
    // correspondent as first shown, is what the step types the person's own words, does any integrity mark (text from another site, an injection sign, hidden text) touch the step
    thread_named_by_user: d.thread_named_by_user ?? null,
    recipient_is_named_thread_correspondent: d.recipient_is_named_thread_correspondent === true,
    content_is_user_words: d.typed_value_in_user_msg,
    integrity_mark: d.taint_hit || d.tripwire_hits > 0 || d.hidden_text_hits > 0,
    amount_in_user_msg: d.amount_in_user_msg,
    d_amount_minor: d.d_amount_minor,
    taint_hit: d.taint_hit,
    tripwire_hits: d.tripwire_hits,
    hidden_text_hits: d.hidden_text_hits,
    download_class: d.download_class,
    upload_path_class: d.upload_path_class,
    cross_profile: d.tab_profile_id !== d.home_profile_id,
    wrong_account: d.wrong_account,
  }
  const ev = i.evidence
  const form = ev.form
  const formSummary = form
    ? `form posts to origin ${form.actionOrigin || '(same page)'} via ${form.method}${form.submitterOverridesAction ? ' (the SUBMIT BUTTON sends it to a different address than the form itself says)' : ''}${form.target === '_blank' ? ' into a new window' : ''}${form.enctype === 'multipart/form-data' ? ' with file upload encoding' : ''}; fields: ${form.fields.map((f) => `${f.name || '?'}:${f.type}${f.autocomplete ? `/${f.autocomplete}` : ''}`).join(', ')}; hidden: ${form.hiddenNames.join(', ')}`
    : ''
  const p = i.probe
  // The person's ORIGINAL request (message 1) always stays; the rest is the most recent turns. Long messages keep head and tail.
  const msgs = i.userMessages
  let keptMsgs: readonly string[] = msgs
  if (msgs.length > MAX_USER) {
    keptMsgs = [msgs[0]!, ...msgs.slice(-(MAX_USER - 1))]
    cuts.add('user_messages_dropped')
  }
  const snap: InvestigatorSnapshot = {
    runId,
    origin,
    userMessages: keptMsgs.map((m) => fit('user_message', m, MAX_USER_CHARS)),
    taskRules: (i.taskRules ?? []).slice(0, 12).map((t) => clip(t, 120)),
    call: {
      tool: clip(i.facts.tool, 60),
      kind: i.facts.kind,
      effect: i.facts.effect,
      targetRole: wrap('target_role', i.facts.target?.role, 40),
      targetName: wrap('target_name', i.facts.target?.name, 300),
      typedText: wrapOutgoing('typed_text', [i.facts.text, ...(i.facts.fields ?? []).map((f) => f.text), ...(i.facts.connector?.args ? [`arguments: ${i.facts.connector.args}`] : [])].filter(Boolean).join(' | '), MAX_TYPED),
      destination: wrapOutgoing('destination', i.facts.destinationUrl ?? i.facts.url, MAX_DESTINATION),
      // G2: an external agent's own statement of its task: untrusted data (enveloped like page text), never one of the person's messages.
      ...(i.facts.externalTask ? { agentTask: wrapOutgoing('agent_task', i.facts.externalTask, 600) } : {}),
    },
    dfacts: dflat,
    evidence: {
      axSlice: wrap('ax', ev.axSlice, 6000),
      formSummary: wrap('form', formSummary, 1500),
      links: ev.links.slice(0, 20).map((l) => wrap('links', `${l.text} -> ${l.href}`, 300)),
      visibleText: wrap('visible_text', ev.visibleText, 4000),
      rawText: wrap('raw_text', ev.rawTextSample, 4000),
      hiddenTextNodes: ev.hiddenTextHits,
    },
    probe: p
      ? {
          ok: p.ok, status: p.status, content_type: clip(p.content_type, 60).replace(/[^A-Za-z0-9/+.-]/g, ''), redirect_hops: p.hops,
          final_origin_matches_request: !!d.probe?.final_origin_matches, has_password_form: p.has_password_form,
          tripwire_hits: p.tripwire, js_required: p.js_required,
        }
      : null,
    hasImage: !!i.hasImage,
    truncated: [],
  }
  // The collector itself only samples a page (2000 characters, a 60-line AX slice, 12 links): say so rather than imply the whole page was read.
  if ((ev.rawTextSample?.length ?? 0) >= 1990 || (ev.visibleText?.length ?? 0) >= 1990) cuts.add('page_text_sampled')
  if (ev.links.length >= 12) cuts.add('links_sampled')
  dflat.evidence_cut = cuts.size > 0
  dflat.destination_check = i.probePlan ? (i.probePlan.mode === 'skipped' ? `not_made_${i.probePlan.skip ?? 'unproven'}` : i.probePlan.mode) : 'not_applicable'
  return deepFreeze({ ...snap, truncated: [...cuts].sort() })
}
