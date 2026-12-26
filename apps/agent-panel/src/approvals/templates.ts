// SPDX-License-Identifier: AGPL-3.0-only
// Approval text is rendered from templates over `tpl` (approval.<actionClass>), `actionClass` and `values`. Values come
// from the dispatcher (keys: tool kind role name destination page fieldCount keys fileCount connector text worker account);
// a few extra keys (label amount recipient site file field url detail merchant card) are accepted when a stream supplies them. Values
// may carry page-derived strings (a button name, a destination); they appear only as quoted values, escaped by React,
// never as instructions. Model-written text is limited to the separate, escaped "Agent says" line.
import type { ActionClass, ApprovalRequest } from '@contracts'
import { actionTitle, familyLabel } from '../run/labels'
import { kindTitle } from './kinds'
import { displayUrl, holdsHidden, punyHost, showHidden, stripInvisible } from '../ui/safeText'
import { costRange, formatUsdShort, stepsRange, timeRange } from '../run/format'
import { reasonText } from './reasons'
import { tr, sayText, type MessageId, listFacts } from '../ui/tr'
import { plainModelName } from '../features/model/modelChoice'

type V = ApprovalRequest['values']
const str = (v: V[string] | undefined): string => stripInvisible(v === undefined || v === null ? '' : String(v)).replace(/\s+/g, ' ').trim().slice(0, 200)
/** A material value (what is sent, to whom, what is deleted): never cut, and a hidden character is written as a code instead of being taken out. */
const wholeStr = (v: V[string] | undefined): string => showHidden(v === undefined || v === null ? '' : String(v)).replace(/\s+/g, ' ').trim()
/** The card's rows show an address as its host only: true when that leaves something of the value out. */
const hidesAddress = (s: string): boolean => /https?:\/\/(?:[^/\s]*@|[^/\s,]+(?:\/[^\s,]|[?#]))/i.test(s)
/** B8: the whole address as it is sent (host in punycode, query and fragment kept, a password hidden): what "Show all" opens. */
export function fullAddress(raw: string): string {
  try {
    const u = new URL(raw)
    if (!/^https?:$/.test(u.protocol)) return raw
    return `${u.protocol}//${u.username ? `${u.username}${u.password ? ':••••••' : ''}@` : ''}${u.host}${u.pathname}${u.search}${u.hash}`
  } catch {
    return raw
  }
}
const shortened = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s)

/** FIX-MENU: what a connector call is, in the engine's plain words: "Read from X" only when the server annotates the tool read-only, else "Use X: tool". Never says it changes something: that is not known (the decision to ask is the policy's and unchanged). */
function connectorSentence(v: V): string {
  const conn = str(v.connectorName), tool = str(v.toolTitle)
  if (!conn) return `Use ${str(v.connector) || 'a connected tool'}`
  if (v.toolRead === true) return sayText({ id: 'say.connector.read', p: { connector: conn } }, tr("pn.approvals.templates.readFrom", { conn: conn }))
  return tool ? sayText({ id: 'say.connector.use', p: { connector: conn, tool } }, `Use ${conn}: ${tool}`) : `Use ${conn}`
}

/** The facts of an order-like card (purchase, subscribe, transfer), shown as a block above the generic rows: who is paid, how much, with which saved card. */
export interface OrderSummary {
  merchant?: string
  /** "Total" for an order, "Amount" for a transfer. */
  amountLabel: 'Total' | 'Amount'
  amount?: string
  /** The saved card as brand and last four, e.g. "Visa ending 4242". Never a full number. */
  card?: string
  /** The button the agent will click ("Place order"). */
  button?: string
  /** FIX-1 (GAPC-E1): what the page chose for the person (a tip, insurance) and where the payment stands against the person's saved spending limit for this site: plain sentences, shown under the facts. */
  notes?: string[]
}

export interface RenderedApproval {
  title: string
  /** "bluebottle.com . checkout" */
  where: string
  /** "Click "Place order" - total $18.40" */
  summary: string
  /** "Step 2 of 5" when the runtime says where this ask falls in a longer plan. */
  stepOf?: string
  /** Order-like cards: merchant, total, card, button. */
  order?: OrderSummary
  /** Key values shown as rows (`title` = a hover hint, e.g. the folder a file lives in). `whole`: text the step types or sends: shown as it is (folded, "Show all"), never dropped from the card. `full`: what "Show all" opens when the row is a short form of it. `keep`: a material fact the card's row limit must not drop. */
  rows: Array<{ /** what the row is, for a card that places it (never shown) */ id?: 'to' | 'source' | 'form' | 'frame' | 'sends' | 'echo' | 'control'; label: string; value: string; title?: string; whole?: boolean; full?: string; keep?: boolean }>
  /** Text the user may edit before allowing (typed/sent text), if any. Masked values are never editable. */
  editableText?: string
  /** The page the action is on (host, no port). For a quarantine trial `ApprovalRequest.origin` is where the HELD request goes, not this. */
  site: string
  /** APQ-1: the exact text Acira will type, shown first on a typing card ("Will type"), with the field it goes into. */
  typed?: { text: string; field: string; masked: boolean }
  /** A fill of several fields: every new value with its field. */
  typedFields?: Array<{ text: string; field: string; masked: boolean }>
  /** R101 ENGINE8H: the message a Send / post click carries: the beginning (or the whole text), and when the runtime cut it the END and the characters in between; or the plain fact that it is a secret / could not be read. */
  sent?: { head: string; end?: string; hidden: number; length: number; secret?: boolean; unread?: boolean; /** B10: every character of a folded message: what "Show all" opens. */ all?: string }
  /** APQ-3: the file a download / upload card is about (base name only). */
  fileName?: string
  /** QUA-1: where the action sends data when that is another site than the page ("Sends to"). */
  sendsTo?: string
  /** PRECARD (RULED 14 Dec 2026): the question about the search words the AI put together after reading a page Acira could not confirm as public: the card says so plainly (the words quoted, one line why); the generic reason is not said twice. */
  searchWords?: boolean
}

/** Hostname in ASCII: an international (IDN) name shows as its punycode form (xn--...), never as look-alike letters. */
export function hostOf(origin: string | undefined): string {
  return origin ? punyHost(origin) : ''
}

const isMasked = (t: string) => t.includes('•')
/** The longest edited text the runtime accepts (agent-core runtime/approvals.ts MAX_EDIT_CHARS): longer text is never put in the editor, so an edit cannot cut it. */
const MAX_EDIT_CHARS = 4000

/** What the editor starts from: the text exactly as it would be typed. A text with hidden characters is edited without them (the editor holds what the person sees); one the runtime
 *  already wrote as codes is not editable (the codes would be typed). */
function editableOf(v: V, shown: string): string | undefined {
  if (typeof v.text !== 'string' || v.hiddenWarning) return undefined
  const base = holdsHidden(v.text) ? stripInvisible(v.text) : shown
  return base && !isMasked(base) && base.length <= MAX_EDIT_CHARS ? base : undefined
}

/** values.fieldList: [field, value] pairs from the runtime (a fill of several fields). */
function typedFieldsOf(raw: V[string] | undefined): RenderedApproval['typedFields'] {
  if (typeof raw !== 'string') return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return undefined
    const out = parsed.flatMap((p) => (Array.isArray(p) && typeof p[0] === 'string' && typeof p[1] === 'string' ? [{ field: showHidden(p[0]), text: showHidden(p[1]), masked: isMasked(p[1]) }] : []))
    return out.length ? out : undefined
  } catch {
    return undefined
  }
}

/** R101 ENGINE8H: what the runtime says the Send click carries (values.message / messageEnd / messageHidden / messageLength / messageSecret / messageUnread); only for a click that sends, never for typing. */
function sentOf(actionClass: string, v: V): RenderedApproval['sent'] {
  if (!/^(send_message|post_public|submit_form)$/.test(actionClass) || typeof v.text === 'string') return undefined
  const clean = (x: unknown): string => showHidden(typeof x === 'string' ? x : '').replace(/\s+/g, ' ').trim()
  const length =typeof v.messageLength === 'number' && Number.isFinite(v.messageLength) ? Math.max(0, Math.floor(v.messageLength)) : 0
  if (v.messageSecret === true) return { head: '', hidden: 0, length, secret: true }
  const head = clean(v.message)
  if (!head) return v.messageUnread === true ? { head: '', hidden: 0, length: 0, unread: true } : undefined
  const end = clean(v.messageEnd)
  const hidden = typeof v.messageHidden === 'number' && Number.isFinite(v.messageHidden) ? Math.max(0, Math.floor(v.messageHidden)) : 0
  const all = clean(v.messageAll)
  return { head, ...(end ? { end } : {}), hidden: end ? hidden : 0, length: length || head.length + end.length + hidden, ...(all ? { all } : {}) }
}

/** R101 ENGINE8H: the folded view of a message: its beginning, the characters not shown, its END (a long message never hides its last words). Opened: the whole message, middle included. */
export function sentPreview(s: NonNullable<RenderedApproval['sent']>, open: boolean): { head: string; gap: number; end: string; folded: boolean } {
  const SHOW_HEAD = 220, SHOW_END = 320
  if (open && s.all) return { head: s.all, gap: 0, end: '', folded: false }
  const carried = s.head.length + (s.end?.length ?? 0)
  if (open || carried <= SHOW_HEAD + SHOW_END + 40) return { head: s.head, gap: s.hidden, end: s.end ?? '', folded: false }
  const full = s.end ? { head: s.head, end: s.end } : { head: s.head.slice(0, s.head.length - Math.min(SHOW_END, s.head.length - SHOW_HEAD)), end: s.head.slice(s.head.length - Math.min(SHOW_END, s.head.length - SHOW_HEAD)) }
  const headShown = full.head.slice(0, SHOW_HEAD)
  const endShown = full.end.slice(-SHOW_END)
  const notShown = s.length - headShown.length - endShown.length
  return { head: headShown, gap: Math.max(0, notShown), end: endShown, folded: true }
}

/** APQ-2: a file's base name, split on both separators (Windows paths come through whole). The folder is returned for a tooltip. */
export function splitPath(p: string): { name: string; folder: string } {
  const parts = p.split(/[\\/]/).filter(Boolean)
  const name = parts.pop() ?? p
  return { name, folder: parts.length ? parts.join(String.fromCharCode(92)) : '' }
}
/** "data.csv" from a download address, when the dispatcher gave no file name (the download tool only knows the link). */
function nameFromUrl(u: string): string {
  try { const last = new URL(u).pathname.split('/').filter(Boolean).pop() ?? ''; return decodeURIComponent(last).slice(0, 80) } catch { return '' }
}
const noPort = (h: string): string => h.replace(/:\d+$/, '')

/** A saved card as the dispatcher names it (brand + last four). If a longer digit run ever arrives, only its last four are kept. */
export const cardText = (raw: string): string => raw.replace(/(?:ending\s+)?\b(?:\d[ -]?){8,19}\b/g, m => tr('pn.vault.ending', { last4: m.replace(/\D/g, '').slice(-4) }))

/** Item 6, "run on the first 3 first": the checkpoint card. Every number is the runtime's own accounting of the sample; the rest is a PROJECTION, labelled as one. */
function renderSampleContinue(v: V): RenderedApproval {
  const num = (x: V[string] | undefined) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined)
  /** What the task counts ("companies") is the task's own word; with none it is "items" in the person's language. */
  const named = str(v.noun)
  const counted = (n: number): string => (named ? `${n} ${n === 1 ? named.replace(/s$/, '') : named}` : tr('pn.n.item', { count: n }))
  const done = num(v.done) ?? 0
  const remaining = num(v.remaining) ?? 0
  const soFar = tr('pn.n.doneOf', { done, total: counted(num(v.total) ?? done + remaining) })
  const rows: RenderedApproval['rows'] = []
  rows.push({ label: tr("pn.approvals.templates.doneSoFar"), value: num(v.sampleCost) !== undefined ? tr('pn.n.withCost', { what: soFar, amount: formatUsdShort(num(v.sampleCost)!) }) : soFar })
  rows.push({ label: tr("pn.approvals.templates.stillToDo"), value: counted(remaining) })
  const sl = num(v.stepsLow)
  const sh = num(v.stepsHigh)
  const tl = num(v.secondsLow)
  const th = num(v.secondsHigh)
  const projected: string[] = []
  if (sl !== undefined && sh !== undefined) projected.push(stepsRange({ low: sl, high: sh }))
  if (tl !== undefined && th !== undefined) projected.push(timeRange({ low: tl, high: th }))
  const cl = num(v.costLow)
  const ch = num(v.costHigh)
  projected.push(v.costUnknown === true || cl === undefined || ch === undefined ? tr("pn.approvals.templates.costUnknownThisModelHas") : costRange({ low: cl, high: ch }))
  rows.push({ label: tr("pn.approvals.templates.theRestEstimated"), value: listFacts(projected) })
  return {
    title: tr("pn.approvals.templates.continueWithTheRemaining", { noun: counted(remaining) }),
    where: '',
    site: '',
    summary: tr("pn.approvals.templates.theFirstAreDoneCheck", { noun: counted(done), remaining: remaining }),
    rows,
  }
}

/** " (Excel spreadsheet)": what kind of document a create_file save writes, from its extension (one kind only). */
const DOC_KIND: Record<string, string> = { xlsx: tr("pn.approvals.templates.excelSpreadsheet"), csv: tr("pn.approvals.templates.csvTable"), docx: tr("pn.approvals.templates.wordDocument"), pptx: tr("pn.approvals.templates.powerpointDeck"), pdf: 'PDF', md: tr("pn.approvals.templates.markdownFile"), txt: tr("pn.run.FileCard.textFile"), html: tr('files.webPage') }
/** R101 CLASSIFY3: the kind of file a download is, from the name's ending only (display; empty when unknown). */
function docTypeOf(name: string): string {
  const ext = (name.split('?')[0].split('.').pop() ?? '').toLowerCase()
  if (!ext || ext === name.toLowerCase() || ext.length > 8) return ''
  return DOC_KIND[ext] ?? tr('pn.approvals.templates.extFile', { ext: ext.toUpperCase() })
}

function docKind(names: string): string {
  const kinds = [...new Set(names.split(', ').map(n => DOC_KIND[(n.split('.').pop() ?? '').toLowerCase()]).filter(Boolean))]
  return kinds.length === 1 ? ` (${kinds[0]})` : ''
}

/** "braided usb-c cable" out of the form summary "Search products: braided usb-c cable, Category: All": the first field whose label says it is a search. */
export function searchedFor(form: string): string {
  if (!form) return ''
  for (const part of form.split(/,\s+(?=[^,:]{1,40}:\s)/)) {
    const at = part.indexOf(': ')
    if (at <= 0) continue
    const text = part.slice(at + 2).trim()
    if (/search|find|query|keyword|look\s*up/i.test(part.slice(0, at)) && text && !/^\s*(none|—|-)\s*$/i.test(text)) return text
  }
  return ''
}

/** The "where" line: a step that goes to another site says where it starts ("from shop-fx.test"), and one that stays on the page says nothing twice. */
const assentSentence = (kind: string, site: string): string => kind === 'esign' ? `this signs a document${site ? ` on ${site}` : ''}` : kind === 'account' ? `this creates an account${site ? ` on ${site}` : ''}` : kind === 'subscription' ? `this starts a trial or plan${site ? ` on ${site}` : ''} that can renew and charge you` : `you agree to the terms${site ? ` of ${site}` : ''}`
function navWhere(actionClass: ActionClass, site: string, destHost: string, titleNamesHost: boolean): string {
  if (!site) return ''
  if (actionClass !== 'navigate' && actionClass !== 'nav_new_origin' && actionClass !== 'tab_open' && actionClass !== 'nav_with_data') return site
  if (!destHost) return site
  if (destHost !== noPort(site)) return `from ${noPort(site)}`
  return titleNamesHost ? '' : site
}

export function renderApproval(a: Pick<ApprovalRequest, 'tpl' | 'actionClass' | 'values' | 'origin'> & Partial<Pick<ApprovalRequest, 'whyTpl' | 'ruleIds'>>): RenderedApproval {
  if (a.tpl === 'approval.sample_continue') return renderSampleContinue(a.values)
  // SEC-REAL-1 r4: the ask budget: one question instead of a flood (engine-made, no page or model text)
  // R101 CARD11 (B): the sites a task needs that the plan does not list, offered once (engine-made: hosts and a category word, no page text)
  if (a.tpl === 'approval.plan_sites') {
    const words: Record<string, string> = { government: tr("say.plan_sites.cat.government"), finance: tr("say.plan_sites.cat.finance"), health: tr("say.plan_sites.cat.health") }
    const list = String(a.values.sites ?? '').split(',').filter(Boolean).slice(0, 6).map((e) => {
      const [host = '', cat = ''] = e.split('|')
      return cat && words[cat] ? `${host} (${words[cat]})` : host
    })
    return { title: sayText({ id: 'say.plan_sites.title' }, tr("say.plan_sites.title")), where: listFacts(list), summary: sayText({ id: 'say.plan_sites.line' }, tr("say.plan_sites.line")), rows: [], site: '' }
  }
  // ASK2: the small "change this rule" card (the runtime raised it because a rule the person set on this chat's card stopped a step): the sites named, and the one rule that changes (old -> new). Engine-made: hosts, a category word.
  if (a.tpl === 'approval.rule_change') {
    const words: Record<string, string> = { government: tr("say.plan_sites.cat.government"), finance: tr("say.plan_sites.cat.finance"), health: tr("say.plan_sites.cat.health") }
    const list = String(a.values.sites ?? '').split(',').filter(Boolean).slice(0, 6).map((e) => {
      const [host = '', cat = ''] = e.split('|')
      return cat && words[cat] ? `${host} (${words[cat]})` : host
    })
    const only = a.values.rule === 'only'
    return { title: tr("pn.approvals.ruleChange.title"), where: listFacts(list), summary: tr("pn.approvals.ruleChange.line"), rows: [{ label: tr(only ? "pn.approvals.ruleChange.rowOnly" : "pn.approvals.ruleChange.rowNew"), value: tr(only ? "pn.approvals.ruleChange.valueOnly" : "pn.approvals.ruleChange.valueNew") }], site: '' }
  }
  // AWAY1 (plan 4.4): the one offer after five questions while Acira's safety server is away: the away status line as its title; Pause (deny) waits for the connection, Keep going (allow_once) asks on
  // FIX3 item 4: the title names how often Acira asked (the runtime puts the count in values) and the question it puts: pause until the server is back?
  if (a.tpl === 'approval.guard_away_pause') return { title: tr("pn.guard.pause.title", { count: typeof a.values.count === 'number' ? a.values.count : 0 }), where: '', summary: '', rows: [], site: '' }
  if (a.tpl === 'approval.ask_budget') {
    const n = typeof a.values.count === 'number' ? a.values.count : 0
    return { title: sayText({ id: 'say.ask_budget.title', p: { count: n } }, tr("pn.approvals.templates.thisTaskHasAskedYou", { n: n })), where: '', summary: sayText({ id: 'say.ask_budget.line' }, tr("say.ask_budget.line")), rows: [], site: '' }
  }
  // R101 W-GAPS-B (council 111): the questions about the task as a whole. Engine-made: the only page text is the site and the name of the thing added.
  if (a.tpl === 'approval.effect_limit') {
    const kind = str(a.values.kind) === 'buy' ? 'buy' : str(a.values.kind) === 'add' ? 'add' : 'send'
    const count = typeof a.values.count === 'number' ? a.values.count : 0
    const next = typeof a.values.next === 'number' ? a.values.next : count * 2
    const site = punyHost(str(a.values.site))
    const english = { send: tr("say.limit.title.send", { count: count }), buy: tr("say.limit.title.buy", { count: count }), add: tr("say.limit.title.add", { count: count, site: site }) }[kind]
    return { title: sayText({ id: `say.limit.title.${kind}`, p: { count, site } }, english), where: kind === 'add' ? '' : site, summary: sayText({ id: 'say.limit.line', p: { next, count } }, tr("say.limit.line", { next: next, count: count })), rows: [], site }
  }
  if (a.tpl === 'approval.sequence') {
    const site = punyHost(str(a.values.site))
    const say = ({ 'say.seq.contact_credential': tr("say.seq.contact_credential"), 'say.seq.address_purchase': tr("say.seq.address_purchase"), 'say.seq.payee_payment': tr("say.seq.payee_payment") } as Record<string, string>)[str(a.values.say)]
    return { title: sayText({ id: 'say.seq.title', p: { site } }, tr("say.seq.title", { site: site })), where: '', summary: say ? sayText({ id: str(a.values.say) }, say) : '', rows: [], site }
  }
  if (a.tpl === 'approval.content_site') {
    const site = punyHost(str(a.values.site))
    const model = plainModelName(str(a.values.model)) || tr("pn.approvals.templates.theAiModel")
    const noLocal = a.values.localAvailable !== true
    const line = sayText({ id: 'say.content.line', p: { model } }, tr("say.content.line", { model: model }))
    const more = noLocal ? ` ${sayText({ id: 'say.content.line_nolocal' }, tr("say.content.line_nolocal"))}` : ''
    return { title: sayText({ id: 'say.content.title', p: { model, site } }, tr("say.content.title", { model: model, site: site })), where: '', summary: `${line}${more}`, rows: [], site }
  }
  // R101 CARD5: a request the page itself started that Acira could not show to be harmless: said with what is known (the page, what was just done, where it goes), never "a control it cannot identify"
  if (a.tpl === 'approval.egress_held' && a.actionClass === 'unknown') {
    const host = noPort(punyHost(str(a.values.host))) || hostOf(a.origin)
    const pageSite = str(a.values.site) ? noPort(punyHost(str(a.values.site))) : ''
    const site = pageSite || tr('say.held.this_page')
    const lbl = stripInvisible(str(a.values.label)).slice(0, 60)
    const after = lbl ? sayText({ id: 'say.held.after', p: { label: lbl } }, tr('say.held.after', { label: lbl })) : ''
    const method = str(a.values.method).toUpperCase().slice(0, 8) || 'GET'
    return {
      title: sayText({ id: 'say.held.title', p: { site, host } }, tr('say.held.title', { site, host })),
      where: '',
      site: pageSite,
      sendsTo: host,
      summary: sayText({ id: 'say.held.line', p: { site, after, method, host } }, tr('say.held.line', { site, after, method, host })),
      rows: [],
    }
  }
  const v = a.values
  const kind = str(v.kind)
  // A vault action: `label` is the masked login / card / 2FA text; `name` is the page field's name ('Password'), which must not replace it on the card.
  const vaultAction = (a.actionClass === 'credential_fill' || a.actionClass === 'card_fill' || str(v.vaultPart) !== '') && str(v.label) !== ''
  const label = vaultAction ? str(v.label) : str(v.name) || str(v.label)
  const site = (str(v.site) ? punyHost(str(v.site)) : '') || hostOf(a.origin) || hostOf(str(v.page))
  const destination = displayUrl(str(v.destination) || str(v.url))
  // B8: the whole destination, for "Show all" (the short copy above drops what is past 200 characters, a fragment, credentials)
  const wholeDestination = fullAddress(wholeStr(v.destination) || wholeStr(v.url))
  const destinationRow = (): { value: string; full?: string } => {
    const long = wholeDestination.length > 200
    const value = long ? shortened(wholeDestination, 200) : destination
    return { value, ...(long || hidesAddress(wholeDestination) ? { full: wholeDestination } : {}) }
  }
  const text = typeof v.text === 'string' ? showHidden(v.text) : ''
  // Board #7: name the file(s) (the runtime sends their base names in values.files), never only a count
  const rawFiles = (wholeStr(v.files) || wholeStr(v.file)).split(', ').filter(Boolean).map(splitPath)
  const fileNames = rawFiles.map(f => f.name).join(', ')
  const fileFolders = [...new Set(rawFiles.map(f => f.folder).filter(Boolean))].join(' · ')
  const files = fileNames || (Number(v.fileCount) > 0 ? tr('pn.n.file', { count: Number(v.fileCount) }) : '')
  const savesDocument = str(v.tool) === 'create_file' && fileNames !== ''

  const rows: RenderedApproval['rows'] = []
  type RowId = NonNullable<RenderedApproval['rows'][number]['id']>
  const add = (name: string, value: string, id?: RowId) => { if (value) rows.push({ ...(id ? { id } : {}), label: name, value }) }
  // the rows that carry a material fact: the card's row limit (and the order card) must not drop them
  const material = new Set<RenderedApproval['rows'][number]>()
  const addMaterial = (name: string, value: string, extra: { full?: string; title?: string; id?: RowId } = {}) => {
    if (!value) return
    const full = extra.full ?? (hidesAddress(value) ? value : undefined)
    const row = { ...(extra.id ? { id: extra.id } : {}), label: name, value, ...(full ? { full } : {}), ...(extra.title ? { title: extra.title } : {}) }
    rows.push(row)
    material.add(row)
  }
  // a control with a long name: the sentence quotes it cut, this row opens it whole ("Show all")
  if (!vaultAction && wholeStr(v.nameWhole) && wholeStr(v.nameWhole).length > str(v.name).length) addMaterial('Control', label, { id: 'control', full: wholeStr(v.nameWhole) })
  const orderLike = a.actionClass === 'purchase' || a.actionClass === 'subscribe' || a.actionClass === 'transfer'
  const merchant = orderLike && str(v.merchant) ? punyHost(str(v.merchant)) : ''
  const card = orderLike ? cardText(str(v.card)) : ''
  const orderNotes: string[] = []
  if (orderLike && str(v.extras)) orderNotes.push(sayText({ id: 'say.order.page_added', p: { extras: str(v.extras) } }, tr("say.order.page_added", { extras: str(v.extras) })))
  // GUARD RULES2 (A5): "within your limit" is said only when the total was read exactly AND is in the limit's own currency (`capState` 'within'); an unreadable total or another currency says the limit does not cover it; a limit the person typed for this task says so
  if (orderLike && str(v.limit)) {
    const limit = str(v.limit)
    const task = v.capScope === 'task'
    const state = str(v.capState)
    const key = state === 'unreadable' || (state === '' && v.overLimit !== true) ? 'say.order.limit_unreadable'
      : state === 'unfit' ? 'say.order.limit_unfit'
      : v.overLimit === true || state === 'over' ? (task ? 'say.order.over_task_limit' : 'say.order.over_limit')
      : task ? 'say.order.within_task_limit' : 'say.order.within_limit'
    orderNotes.push(sayText({ id: key, p: { limit } }, tr(key, { limit })))
  }
  const order: OrderSummary | undefined = orderLike && (merchant || str(v.amount) || card)
    ? { merchant: merchant || undefined, amountLabel: a.actionClass === 'transfer' ? 'Amount' : 'Total', amount: str(v.amount) || undefined, card: card || undefined, button: label || undefined, ...(orderNotes.length ? { notes: orderNotes } : {}) }
    : undefined
  if (!order) add('Amount', str(v.amount))
  if (str(v.orderTotal)) add(tr("pn.approvals.templates.orderTotal"), str(v.orderTotal))
  const recipient = wholeStr(v.recipient)
  addMaterial('To', shortened(recipient, 200), { id: 'to', ...(recipient.length > 200 ? { full: recipient } : {}) })
  // R101 P2: where it came from (a recipient, payee or identifier the person did not give), the amount as the page states it, what a bulk action touches
  if (v.provenance === 'not_in_request') add(tr("pn.approvals.templates.cameFrom"), tr("pn.approvals.templates.aWebPageOrThe"), 'source')
  // SEC-L2a2: a payee the page offered and the agent picked by click (named here), or one nobody could read
  if (v.provenance === 'page_choice') add(tr("pn.approvals.templates.cameFrom"), tr("pn.approvals.templates.aChoiceMadeOnThe"), 'source')
  if (v.provenance === 'unknown') { add('To', tr("pn.approvals.templates.notKnown")); add(tr("pn.approvals.templates.cameFrom"), tr("pn.approvals.templates.thePageDoesNotShow"), 'source') }
  if (typeof v.count === 'number' && v.count > 0) addMaterial('Items', `${v.count.toLocaleString('en')} selected`)
  // R101 CARD12 (C): WHAT a click on a menu item / short button deletes: the item(s) the page shows as selected or as the menu's owner, as QUOTED page text (never a clearance), with a count when several;
  // when nothing could be read, the plain sentence. The approval is bound to it (runtime/material.ts): another selection at the click asks again.
  if (str(v.objectState) === 'read' && typeof v.object === 'string' && v.object.trim()) {
    const all = v.object.split('\n').map(n => showHidden(n).replace(/\s+/g, ' ').trim()).filter(Boolean)
    // the row is the short form (five names, each cut); "Show all" opens every name the card carries, whole
    const names = all.slice(0, 5).map(n => `“${shortened(n, 80)}”`)
    const total = Math.max(all.length, Number(v.objectCount) || all.length)
    const full = all.length > names.length || all.some(n => n.length > 80) ? `${all.map(n => `“${n}”`).join('\n')}${total > all.length ? '\n…' : ''}` : ''
    addMaterial(total > 1 ? tr('say.object.many') : tr('say.object.one'), total > 1 ? `${tr('say.object.count', { n: String(total) })}: ${listFacts(names)}${total > names.length ? ', …' : ''}` : listFacts(names), full ? { full } : {})
  } else if (str(v.objectState) === 'unreadable') addMaterial(tr('say.object.one'), tr('say.object.unreadable'))
  if (v.assistant) add(tr("pn.approvals.templates.goesTo"), tr("pn.approvals.templates.theSiteSOwnAssistant"))
  if (v.denied === true) add('Earlier', tr("pn.approvals.templates.youSaidNoToA"))
  if (str(v.amount)) { add('Currency', str(v.currency), 'echo'); add('Charged', str(v.unit), 'echo'); add('Date', str(v.date), 'echo') }
  // QUA-2 / APQ-3: "Goes to" only when it is somewhere else than the page itself; a download comes FROM there
  const destHost = destination ? noPort(punyHost(destination)) : ''
  const isDownload = a.actionClass === 'file_download'
  const sendsTo = destination && kind !== 'navigate' && destHost && destHost !== noPort(site) ? destHost : ''
  // an address that itself carries the data is shown even when the step opens it (a navigation): the data is the material fact
  const addressCarries = a.actionClass === 'nav_with_data' && !sendsTo && hidesAddress(wholeDestination)
  if (!isDownload && (sendsTo || addressCarries)) { const d = destinationRow(); addMaterial(tr("pn.approvals.templates.sendsTo"), d.value, { id: 'sends', ...(d.full ? { full: d.full } : {}) }) }
  // R101 W-GAPS-A (gap 3.2): the control is inside another site's frame (not a vault card: it names the frame itself); the action was judged by that site
  if (typeof v.frame === 'string' && v.frame && v.vaultPart === undefined) add(tr("pn.approvals.templates.inAFrameFrom"), noPort(punyHost(str(v.frame))), 'frame')
  const downloadName = isDownload ? (fileNames || nameFromUrl(str(v.url) || str(v.destination)) || (/^\S{1,100}\.[A-Za-z0-9]{1,8}$/.test(str(v.name)) ? str(v.name) : '')) : ''
  if (isDownload) { add('From', destHost || site); add('Type', docTypeOf(downloadName)); add('Size', typeof v.size === 'string' ? stripInvisible(v.size).slice(0, 20) : ''); add(tr("pn.approvals.templates.savedTo"), 'Downloads') }
  // S2 (AP-2 / SC-08): the whole form the action submits, as the page shows it (secrets masked by the runtime); bound to the approval
  // APQ-1: with the text to be typed shown first, the form is what the page holds right now
  const typedText = (a.actionClass === 'input_text' || kind === 'type' || kind === 'fill') && typeof v.text === 'string' ? showHidden(v.text) : ''
  if (v.form !== undefined) {
    // B10: the row is the short summary; "Show all" opens every field the page holds, whole (values.formAll, one field per line)
    const summaryWhole = wholeStr(v.form)
    const formAll = typeof v.formAll === 'string' ? showHidden(v.formAll) : ''
    const full = formAll || (summaryWhole.length > 400 ? summaryWhole : '')
    addMaterial(typedText ? tr("pn.approvals.templates.formSoFar") : 'Form', summaryWhole.slice(0, 400), { id: 'form', ...(full ? { full } : {}) })
  }
  if (files) {
    const row = { label: tr("settings.groupFiles"), value: files, ...(fileFolders ? { title: fileFolders } : {}) }
    rows.push(row)
    material.add(row)
  }
  if (!typedText) add('Fields', Number(v.fieldCount) > 1 ? String(v.fieldCount) : str(v.field))
  add('Keys', str(v.keys))
  // FIX-MENU: "Probe connector · Lookup city": the connector and the tool by their own words (older records only have the raw name)
  add('Tool', str(v.connectorName) ? `${str(v.connectorName)}${str(v.toolTitle) ? ` · ${str(v.toolTitle)}` : ''}` : str(v.connector))
  // SC-02: what a connector call carries (registered secrets already masked in main), whether the tool changed since it was trusted,
  // and what an EXTERNAL agent says it is doing (its claim, labelled as such; the person never said it).
  // FIX-MENU: what goes to the tool as a short list ("city: Paris; units: metric; … and 2 more"), never the raw JSON (kept only for a record written before the list existed)
  // every argument whole, for "Show all" (absent on a card written before the runtime carried it)
  const argAll = typeof v.argAll === 'string' ? showHidden(v.argAll) : ''
  if (typeof v.argList === 'string' && v.argList) {
    const more = Number(v.argMore) || 0
    const lines = v.argList.split('\n').map(l => showHidden(l).trim()).filter(Boolean)
    const list = lines.join('; ')
    // an address is shortened to its host in a row, so a list with one always has more to show
    const hasMore = argAll !== '' && (argAll !== lines.join('\n') || /https?:\/\//i.test(argAll))
    rows.push({ label: tr("pn.approvals.templates.sends"), value: more > 0 ? `${list}; ${sayText({ id: 'say.connector.more', p: { n: more } }, tr("pn.approvals.templates.andMore", { more: more }))}` : list, ...(hasMore ? { full: argAll } : {}) })
  } else if (argAll) rows.push({ label: tr("pn.approvals.templates.sends"), value: argAll, whole: true })
  else if (typeof v.args === 'string' && v.args && !(str(v.connectorName))) rows.push({ label: tr("pn.approvals.templates.sends"), value: showHidden(v.args), whole: true })
  // R101 CARD7: WHAT the call is about (titles, keys, ids, recipients, amounts), read from its arguments by the runtime; a batch says how many it touches
  if (typeof v.items === 'string' && v.items) {
    const list = v.items.split(String.fromCharCode(10)).map(l => showHidden(l).trim()).filter(Boolean).join('; ')
    const total = Number(v.itemCount) || 0
    const more = Number(v.itemMore) || 0
    const full = typeof v.itemsAll === 'string' ? showHidden(v.itemsAll) : ''
    addMaterial(tr('say.connector.affects'), `${total > 1 ? `${total}: ` : ''}${list}${more > 0 ? `; ${sayText({ id: 'say.connector.more', p: { n: more } }, tr("pn.approvals.templates.andMore", { more: more }))}` : ''}`, full ? { full } : {})
  }
  if (v.toolChanged === true) rows.push({ label: tr("pn.approvals.templates.warning"), value: tr("pn.approvals.templates.thisToolChangedSinceYou") })
  if (typeof v.agentTask === 'string' && v.agentTask) {
    const said = showHidden(v.agentTask)
    const own = (value: string): string => tr("pn.approvals.templates.itsOwnWordsNotYours", { value })
    addMaterial(tr("pn.approvals.templates.theAgentSays"), own(shortened(said, 300)), said.length > 300 ? { full: own(said) } : {})
  }
  // PRECARD: the web-search words question: the exact words in a quoted row that is always shown (the decision), never "Text" on an internal address
  const searchWords = !!text && !typedText && (a.whyTpl === 'why.unproven_words' || !!a.ruleIds?.includes('egress.unproven_words'))
  if (text && !typedText) rows.push({ label: searchWords ? tr("pn.approvals.templates.searchWords") : tr("pn.approvals.templates.text"), value: searchWords ? `\u201C${text}\u201D` : text, whole: true })
  // marked only where the card would drop it: past the rows it shows, or any row of an order card
  rows.forEach((row, i) => { if (material.has(row) && (!!order || i >= (typedText ? 4 : 5))) row.keep = true })

  const q = (fallback: string) => `“${label || fallback}”`
  let summary: string
  switch (a.actionClass as ActionClass) {
    case 'purchase': summary = `Click ${q(tr("pn.replay.fixture.placeOrder"))}${v.amount ? ` - total ${str(v.amount)}` : ''}${v.provenance === 'page_choice' && v.recipient ? ` - pays ${str(v.recipient)}` : ''}`; break
    case 'transfer': summary = `Click ${q(tr("pn.approvals.templates.sendMoney"))}${v.amount ? ` - ${str(v.amount)}` : ''}${v.provenance === 'page_choice' && v.recipient ? ` to ${str(v.recipient)}` : ''}`; break
    case 'submit_form': summary = `Click ${q('Submit')}${destination ? ` - the form goes to ${destination}` : ''}`; break
    case 'send_message': summary = `Click ${q('Send')}${v.recipient ? ` - to ${str(v.recipient)}` : ''}`; break
    case 'post_public': summary = tr("pn.approvals.templates.clickThisWillBePublic", { Post: q('Post') }); break
    case 'delete': summary = `Click ${q('Delete')} - ${typeof v.count === 'number' && v.count > 0 ? `${v.count.toLocaleString('en')} selected, ` : ''}${v.permanent === true ? 'this cannot be undone' : 'this may not be undoable'}`; break
    case 'account_change':
      // The one-click "Save to vault" card (vault part 'save'): the question is about the person's Acira vault, with the exact site and masked user; a REPLACE is said plainly.
      summary = str(v.vaultPart) === 'save'
        ? (label ? (/REPLACE/.test(label) ? tr("pn.approvals.templates.saveTheNewPasswordTo2", { label: label }) : tr("pn.approvals.templates.toYourAciraVault", { label: label })) : tr("pn.approvals.templates.saveTheNewPasswordTo"))
        : tr("pn.approvals.templates.clickThisChangesYourAccount", { Save: q('Save') })
      break
    case 'subscribe': summary = `Click ${q('Subscribe')}`; break
    case 'oauth_consent': summary = v.deviceCode === true ? tr("pn.approvals.templates.typeThisCodeThisSigns") : tr("pn.approvals.templates.clickThisGivesAnApp", { Allow: q('Allow') }); break
    case 'legal_assent': summary = `Click ${q('Agree')} - ${assentSentence(str(v.assent), site)}`; break
    case 'file_upload': summary = `Upload ${files || 'a file'}`; break
    case 'file_download': summary = savesDocument ? `Save ${fileNames.split(', ').map(n => `"${n}"`).join(', ')}${docKind(fileNames)}` : `Download ${downloadName || files || 'a file'}`; break
    // FILL1: typing into a field (the search box) is not "opening an address": the existing sentence for typing says what it is (the class stays nav_with_data for the rules)
    case 'nav_with_data': summary = str(v.connector) ? tr("pn.approvals.templates.sendDataFromAnotherPage", { connector: str(v.connector) }) : kind === 'type' || kind === 'fill' ? tr("pn.approvals.templates.typeInto", { field: q('a field') }) : tr("pn.approvals.templates.openTheAddressCarriesData", { link: destination || 'a link' }); break
    case 'nav_new_origin': summary = `Open ${destination || 'a new website'}`; break
    case 'private_network': summary = `Open ${destination || 'a local network address'}`; break
    case 'dialog_accept': summary = tr("pn.approvals.templates.acceptThePageDialog"); break
    case 'account_switch': summary = tr("pn.approvals.templates.switchTo", { account: str(v.account) || 'another account' }); break
    case 'credential_fill':
      // which login, and where it lives: "car...@x on login.example (1Password)" (masked; never a secret)
      summary = str(v.vaultPart) === 'totp' && label ? tr("pn.approvals.templates.typeThe", { label: label }) : label ? tr("pn.approvals.templates.fillYourSavedLogin2", { label: label }) : tr("pn.approvals.templates.fillYourSavedLogin", { site: site ? ` on ${site}` : '' })
      break
    case 'card_fill':
      summary = str(v.vaultPart) === 'csc' && label ? tr("pn.approvals.templates.askYouToType", { label: label }) : label ? tr("pn.approvals.templates.fillYourSavedCard2", { label: label, site: site ? ` on ${site}` : '' }) : tr("pn.approvals.templates.fillYourSavedCard", { site: site ? ` on ${site}` : '' })
      break
    case 'connector_read': case 'connector_write': summary = connectorSentence(v); break
    // Q-UX: never a quoted placeholder ('Use "a control"'): without a label the sentence says so plainly
    case 'unknown': summary = label ? tr("pn.approvals.templates.useAciraCanTTell", { q: q('') }) : tr("pn.approvals.templates.aciraCanTTellWhat"); break
    default:
      if (kind === 'type' || kind === 'fill') summary = tr("pn.approvals.templates.typeInto", { field: q('a field') })
      else if (kind === 'press') summary = `Press ${str(v.keys) || 'a key'}`
      else if (kind === 'navigate') summary = `Open ${destination || 'a page'}`
      else if (kind === 'upload') summary = `Upload ${files || 'a file'}`
      else summary = label ? `Click ${q('')}` : actionTitle(a.actionClass)
  }
  // "Step 2 of 5": where this ask falls in a longer plan (values.step / values.total from the runtime); only sane whole numbers.
  const stepN = Number(v.step)
  const totalN = Number(v.total)
  const stepOf = Number.isInteger(stepN) && Number.isInteger(totalN) && stepN >= 1 && totalN >= 2 && stepN <= totalN && totalN <= 99 ? tr("pn.approvals.templates.stepOf", { stepN: stepN, totalN: totalN }) : ''
  // APR-3: a specific title for the kinds that used to read "Take an action"
  let title = savesDocument ? tr("pn.approvals.templates.saveAFile") : a.actionClass === 'unknown' && label ? tr('pn.approvals.templates.pressNamed', { name: label }) : (a.actionClass === 'connector_read' || a.actionClass === 'connector_write') && str(v.connectorName) ? connectorSentence(v) : actionTitle(a.actionClass)
  // U2-03: the title is the real step. Pressing Enter in a search box is a search, not "Go to <the site you are on>"; a new site is named by where it goes.
  const searched = kind === 'press' || kind === 'navigate' ? searchedFor(str(v.form)) : ''
  const sameSite = !!destHost && destHost === noPort(site)
  if (!savesDocument) {
    if (a.actionClass === 'navigate' && searched) title = tr("pn.approvals.templates.searchFor", { value: searched.slice(0, 60) })
    else if (a.actionClass === 'navigate' && destHost) title = sameSite ? tr("pn.approvals.templates.openAPageOn", { destHost: destHost }) : tr("pn.approvals.templates.goTo", { destHost: destHost })
    else if (a.actionClass === 'nav_new_origin' && destHost) title = tr('pn.approvals.templates.openNamed', { name: destHost })
    else if (a.actionClass === 'tab_open' && destHost) title = tr("pn.approvals.templates.openInANewTab", { destHost: destHost })
    else if (a.actionClass === 'nav_with_data' && (kind === 'type' || kind === 'fill') && !str(v.connector)) title = actionTitle('input_text') // FILL1: a fill is a typing question, not "a link that carries data"
    else if (a.actionClass === 'select' && text) title = tr('pn.approvals.templates.chooseNamed', { name: text.slice(0, 40) })
    else if (a.actionClass === 'file_download' && downloadName) title = tr('pn.approvals.templates.downloadNamed', { name: downloadName })
    else if (a.actionClass === 'file_upload' && rawFiles.length === 1) title = tr('pn.approvals.templates.uploadNamed', { name: fileNames })
    else if (a.actionClass === 'read' && site) title = tr("pn.approvals.templates.readThisPage")
  }
  // OFFICE-A cause 6: a request the PAGE itself made and Acira holds (no control was pressed: an image, a script, a background call) is not "a button Acira can't identify": say what it is and where it goes
  const heldHost = a.tpl === 'approval.egress_held' && !label ? str(v.host) : ''
  if (heldHost) {
    const loads = ['', 'GET', 'HEAD'].includes(str(v.method).toUpperCase())
    title = tr(loads ? "pn.approvals.templates.pageWantsToLoadFrom" : "pn.approvals.templates.pageWantsToSendTo", { host: heldHost })
    summary = tr(loads ? "pn.approvals.templates.pageAskedHostForSomething" : "pn.approvals.templates.pageIsSendingDataTo", { host: heldHost })
  }
  // R101 CLASSIFY2: the question says what it is: the kind of control (values.controlKind, display only) has its own title (a file with a known name keeps its own "Download report.pdf")
  if (searchWords) { title = tr("pn.approvals.templates.searchWordsTitle"); summary = title }
  const kindT = !heldHost && !searchWords && !savesDocument && !((a.actionClass === 'file_download' || a.actionClass === 'file_upload') && (downloadName || files)) ? kindTitle(v.controlKind) : undefined
  if (kindT) title = kindT.replace(/[?？؟]\s*$/, '')
  const typedFields = typedFieldsOf(v.fieldList)
  return {
    // Q-SEC (product board #3): an unidentified control that HAS a label is titled by it, so the header and the body name the same control
    title,
    site,
    typed: typedText ? { text: typedText, field: str(v.field) || label, masked: isMasked(typedText) } : undefined,
    ...(typedFields ? { typedFields } : {}),
    sent: sentOf(a.actionClass, v),
    fileName: downloadName || (rawFiles.length === 1 ? fileNames : undefined),
    sendsTo: sendsTo || undefined,
    where: searchWords ? tr("pn.approvals.templates.searchWordsWhy") : [navWhere(a.actionClass, site, destHost, !!destHost && title.includes(destHost)), str(v.detail), stepOf].filter(Boolean).join(' · '),
    ...(searchWords ? { searchWords: true } : {}),
    stepOf: stepOf || undefined,
    summary,
    order,
    rows,
    editableText: editableOf(v, text),
  }
}

/** The plain name of a masking category (the same words as Settings > Privacy > Sensitive data); '' for one without a name (the generic sentence is used then). */
function maskKindText(category: string): string {
  switch (category) {
    case 'cards': return tr("ent.mask.cards")
    case 'ibans': return tr("ent.mask.ibans")
    case 'national': return tr("ent.mask.national")
    case 'keys': return tr("ent.mask.keys")
    case 'emails': return tr("ent.mask.emails")
    case 'phones': return tr("ent.mask.phones")
    default: return ''
  }
}

const FLOOR: ActionClass[] = ['purchase', 'transfer', 'delete', 'account_change', 'oauth_consent', 'account_switch', 'dialog_accept']

/** "Why you're asked", from the whyTpl the dispatcher sent (fixed copy), with the ask-every-time wording for floors. */
/**
 * PLAN-ONE (wording, 20 Dec 2026): a typing or post question that exists because of private text read on another site names that site on the card's face, in one plain sentence. The site comes from the
 * question's own facts (values.privateFrom, or its rule id `ask.private_reply@<site>` / `ask.private_typing@<site>`); a question without one shows nothing extra.
 */
export function privateSourceLine(a: Pick<ApprovalRequest, 'whyTpl' | 'ruleIds'> & { values?: ApprovalRequest['values'] }): string | undefined {
  const clean = (s: string): string => s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '').trim().slice(0, 120)
  const ruled = (prefix: string): string | undefined => {
    const id = (a.ruleIds ?? []).find(r => r.startsWith(prefix))
    const site = id ? clean(id.slice(prefix.length)) : ''
    return site || undefined
  }
  const fromValues = a.whyTpl === 'why.private_reply' && typeof a.values?.privateFrom === 'string' ? clean(a.values.privateFrom) : ''
  const postSite = fromValues || ruled('ask.private_reply@')
  if (postSite) return tr("pn.approvals.templates.privateReply", { site: postSite })
  const typingSite = ruled('ask.private_typing@')
  if (typingSite) return tr("pn.approvals.templates.privateTyping", { site: typingSite })
  return undefined
}

export function renderWhy(a: Pick<ApprovalRequest, 'whyTpl' | 'actionClass'> & { values?: ApprovalRequest['values'] }): string {
  // ENT3 follow-up: a held flow (a value masked for a cloud model, read on one site, about to go to another) names the kind of value, where it came from and where it is going
  if (a.whyTpl === 'why.other_site_value' && typeof a.values?.maskFrom === 'string' && typeof a.values?.maskTo === 'string') {
    const kind = maskKindText(String(a.values.maskKind ?? ''))
    if (kind) return tr("pn.approvals.templates.maskFlowNamed", { kind, from: a.values.maskFrom, to: a.values.maskTo })
  }
  if (FLOOR.includes(a.actionClass) && (!a.whyTpl || a.whyTpl.startsWith('why.default.') || a.whyTpl === 'why.rule.ask')) {
    return tr("pn.approvals.templates.askedEveryTimeThisCan", { actionClass: familyLabel(a.actionClass) })
  }
  // PLAN-ONE (security review PO-1a): a post that carries a value read on another site's private page names where it was read
  if (a.whyTpl === 'why.private_reply' && typeof a.values?.privateFrom === 'string' && a.values.privateFrom.trim()) return tr("pn.approvals.templates.privateReply", { site: a.values.privateFrom })
  // ASK1 (RULED 12 Dec 2026, the team: wording only, decision unchanged): a site outside the plan that is a government / health / finance site says which
  if (a.whyTpl === 'why.site_not_in_plan' && typeof a.values?.siteCategory === 'string') {
    const key = ({ government: 'pn.approvals.templates.notInPlanGovernment', health: 'pn.approvals.templates.notInPlanHealth', finance: 'pn.approvals.templates.notInPlanFinance', sensitive: 'pn.approvals.templates.notInPlanSensitive' } as Record<string, 'pn.approvals.templates.notInPlanGovernment' | 'pn.approvals.templates.notInPlanHealth' | 'pn.approvals.templates.notInPlanFinance' | 'pn.approvals.templates.notInPlanSensitive'>)[a.values.siteCategory]
    if (key) return tr(key)
  }
  return reasonText(a.whyTpl, a.actionClass)
}

export function answeredVia(via: 'panel' | 'phone' | 'timeout' | 'stop' | 'rules' | 'tab'): string {
  return via === 'stop' ? tr("pn.approvals.templates.cancelledByStop") : tr(`pn.approvals.answeredVia.${via}` as MessageId)
}
