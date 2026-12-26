// SPDX-License-Identifier: AGPL-3.0-only
// CUT2A: the device side of the question model (policy/ask-model.ts): what the person's words, the labels of read data and the connected apps say, read on the device.
// No decision here: decideAsk / decideConnector / decideClearance (and the families and reasons they use) stay in ./ask-model, which re-exports this module unchanged.

import { isQuarantineCode } from '../quarantine/q-codes' // SRV3 item B
import { type ConnectedApp, appsNamedAt, appsNamedIn, APP_CHANGE_WORDS } from '../mcp/tool-family'
import { isUserContentHost } from './site-identity'
import { KNOWN_SITES, markedAsSource, normalizeIntentText, webSearchAsked } from './intent'
import { isSearchEngineUrl } from './urls'
import { sensitiveCategoryOfUrl } from './sensitive-sites'

export type AskPoint = 'step' | 'held' | 'sentinel'

/** The facts a question is decided on. Shapes, sites and labels only: never values, page text or credentials (it is recorded in test mode). */
export interface AskFacts {
  point: AskPoint
  /** The reason the existing machinery gave (why template, held template or sentinel reason). */
  reason: string
  /** The action family: the step's class, the class of what a held input sends, or 'request' for a page's own request. */
  family: string
  /** Registrable site of the page acted on (or of the page that sent the request). */
  site: string
  /** Registrable site the data / request / navigation goes to ('' = the page's own site). */
  dest?: string
  /** Foreign labels the action / request itself carries (sites, 'vault', 'file', 'account'); [] = nothing foreign; undefined = cannot tell. */
  carried?: string[]
  /** Foreign labels of what the agent put into this tab (typed / pasted / filled / data-carrying address). */
  tabForeign: string[]
  /** The ask came from a rule the person set (user layer, a task row, a limit) or a locked row: never lowered. */
  personRule?: boolean
  locked?: boolean
  /** The run saw an injection signal (tripwire, hidden text, Careful posture after a suspicious page). */
  injection?: boolean
  /** A real <form> commit (not Enter in a control that belongs to no form). */
  formCommit?: boolean
  /** Test mode only (recorded, never read by the decision): why the facts are what they are (judge flags, page / frame request, what the body can carry). */
  trace?: string
  /** The action goes beyond what the person's words say (a quantity far above the number they wrote): the person decides. */
  beyondRequest?: boolean
  /** R101 CARD7: a connected app's tool: Checked by Acira (the catalog's own address). Anything else starts every tool at Ask. */
  verified?: boolean
  /** R101 CARD11: everything this action carries that was read elsewhere is a short title (a product name) typed into a SEARCH box / a search address (dispatcher.searchTitleOnly). Only then does a comparison flow apply. */
  searchTitle?: boolean
}

/** R101 CARD7: the family of a connected app's tool call is `connector:<read|create|update|delete|send|share|pay|account|other>` and `site` is `mcp:<app>`. */
export const CONNECTOR_PREFIX = 'connector:'
/**
 * R101 CARD8B: the origin Acira's OWN tool catalogue answers under (the `connector_tools` search / load tool: tool names, descriptions and counts, never an app's data). A real run calls it before the first
 * connector tool, so the run "read" it, and a model-composed argument carried its label: every call looked like a flow from an unnamed place (`flow|mcp:connectors>mcp:notion`) and asked. It holds no
 * person data, so it is not a place data can come from. Only the exact catalogue origin is skipped: any other mcp origin (another app's result) and every site still labels a value.
 */
export const CONNECTOR_CATALOGUE_ORIGIN = 'mcp:connectors'
export const appSite = (slug: string): string => `mcp:${slug}`

/** browse: open, read, click its links and controls; search: also type into its fields and press Enter (a search / filter form, never a document); write: also edit content and fill the basket. */
export type ClearLevel = 'browse' | 'search' | 'write'

export interface Clearance {
  /** registrable site -> what the task clears there */
  sites: ReadonlyMap<string, ClearLevel>
  /** cross-site flows the person's words name (registrable sites) */
  /** `titleOnly` (R101 CARD11): the task names the places to compare, with no direction: only a short title typed into a search box goes between them, never a price, a passage or a form field. */
  flows: ReadonlyArray<{ from: string; to: string; titleOnly?: boolean; /** agent review round 2 (device only, never on the wire): on a web-search row, the kinds of data the person named as what goes into the search ("order number", "name"); absent = none named */ data?: readonly string[]; /** R101 ENGINE4: the person's words ask to look something up on the web using details from `from` (a private place they named); `to` is WEB_SEARCH_DEST */ webSearch?: boolean; /** R101 CARD19 (D2): the person's words write what the named places give INTO a document / app of a shared-content host they named by its product name; one way only. */ docDest?: boolean; /** R101 ENGINE8D (D4): the person's words send a summary of what was read TO `to` (a site they typed); `from` is READ_ANY: a page of this run (never the vault, an account or an app) */ anyRead?: boolean }>
}

/** R101 ENGINE8D (D4): the `from` of an anyRead flow row (no site is named as the source: "the private page"). */
export const READ_ANY = '*read'
/** R101 ENGINE8D (D4): the person's words just before a site they typed ask for a summary to go there ("mail me a summary on", "send a recap of it to", "post the summary at"). */
export const SUMMARY_TO_SITE =/\b(?:mail|e-?mail|send|post|forward|share|write)\b[^.;\n]{0,40}\b(?:summary|summaries|recap|digest|overview|notes)\b[^.;\n]{0,30}\b(?:on|to|via|at|in|into|using)\s+(?:https?:\/\/)?(?:www\.)?$/i
/** A label anyRead may stand for: a site's registrable domain (not the vault, a profile / account label, an app, a file). */
const readSiteLabel = (l: string): boolean => l !== 'vault' && !l.includes(':') && !l.includes('/') && /^[a-z0-9.-]+\.[a-z]{2,24}$/i.test(l)

export type AskRule = 'unverified' | 'floor' | 'beyond_request' | 'person_rule' | 'injection' | 'not_lowerable' | 'vault' | 'flow' | 'unknown' | 'not_cleared' | 'cleared' | 'flow_named' | 'no_data' | 'remembered'
export interface AskDecision {
  decision: 'ask' | 'pass'
  rule: AskRule
  /** For an ask that may be remembered: the key a yes is remembered under. */
  key?: string
}

/** Rule 1. A floor family is always the person's (or a Block). */
export const FLOOR_FAMILIES: ReadonlySet<string> = new Set([
  'purchase', 'subscribe', 'transfer', 'send_message', 'post_public', 'delete', 'account_change', 'oauth_consent', 'credential_entry', 'credential_fill',
  'payment_entry', 'card_fill', 'account_switch', 'legal_assent', 'file_upload', 'private_network', 'blocked_scheme', 'connector_write', 'dialog_accept',
  // LAND18: the vault typing a sign-in code that was e-mailed to the person is its own consented vault action (a floor like credential_fill): typing words never clear it
  'mail_code_fill',
])

/**
 * R101 CARD6: the lock on a verdict is Acira's OWN default row (every rule id is a shipped default: `default.*`, an effect marker `effect.*`, or an engine rule such as B7 / C1), not a rule the person set. A person's rule
 * (user layer, a task row, a limit) keeps its meaning whatever its lock: it is never read as Acira's own.
 */
export function isAcirasOwnLock(ruleIds: readonly string[] | undefined): boolean {
  return !!ruleIds && ruleIds.length > 0 && ruleIds.every((id) => /^(default[.]|effect[.]|[A-Z][0-9]+$)/.test(id) || isQuarantineCode(id))
}

/**
 * R101 CARD9B: ONE definition of "what is foreign to this destination" and "is that flow the person's", used by the question model (web steps and connector calls) AND by the quarantine mirror in the dispatcher
 * (the cross_site_flow trigger). Before, the mirror counted the connector catalogue (`mcp:connectors`: tool names, no person data) and the company's own static host as foreign, and ignored the values in an address, so
 * a flow the person named and approved on the plan card was cleared by the question model and then asked again by the quarantine. A flow is named only for a site / app the task names, from a place the task names
 * to it, in that order of words (see `clearanceOf`); a user-content host (anyone can publish there) never benefits; the vault never does.
 */
export function foreignLabels(labels: readonly string[], dest: string): string[] {
  return [...new Set(labels.filter((l) => l && l !== dest && l !== CONNECTOR_CATALOGUE_ORIGIN && !sameCompanyEndpoint(l, dest)))]
}
/**
 * R101 ENGINE4: the accepted "search the web using details from <place>" rows cover a general web-search destination for the labels they name (a label = a site's registrable domain, `mcp:<app>`, or a file).
 * `any` covers every label but the vault and a sensitive site. Used by flowIsNamed, so the older named-flow checks of the gate and the question model agree with the egress decision's rule 4.
 */
function webSearchCoversLabels(foreign: readonly string[], c: Clearance, destHost: string | undefined, destAddress?: string): boolean {
  if (!destHost || foreign.length === 0) return false
  const rows = c.flows.filter((f) => f.to === WEB_SEARCH_DEST && f.webSearch === true)
  if (rows.length === 0) return false
  try {
    // R101 ENGINE5a (S1): the row covers a web-SEARCH request (host + path + terms parameter), never a whole search company's domain; no address = not covered
    if (!destAddress || !/^https?:\/\//i.test(destAddress) || !isSearchEngineUrl(new URL(destAddress))) return false
  } catch {
    return false
  }
  const any = rows.some((f) => f.from === ANY_PRIVATE_PLACE)
  return foreign.every((l) => {
    if (l === 'vault' || l === 'clipboard' || l === 'acira:tabs') return false
    if (!l.startsWith('mcp:') && /./.test(l) && sensitiveCategoryOfUrl(`https://${l}/`)) return false
    if (any) return true
    if (!l.startsWith('mcp:') && !/./.test(l)) return rows.some((f) => f.from === LOCAL_FILE_PLACE)
    const kinds = placeKindsOf(l.startsWith('mcp:') ? 'connector' : /\./.test(l) ? 'page' : 'file', l)
    return rows.some((f) => f.from === l || kinds.some((k) => f.from === `${KIND_PLACE_PREFIX}${k}`))
  })
}

export function flowIsNamed(foreign: readonly string[], dest: string, c: Clearance, destHost?: string, searchTitle = false, destAddress?: string): boolean {
  if (webSearchCoversLabels(foreign, c, destHost, destAddress)) return true
  if (foreign.length === 0 || !dest || !c.sites.has(dest)) return false
  if (foreign.includes('vault')) return false
  try {
    // the destination's FULL host counts too: docs.google.com / sites.google.com are user-content hosts although their registrable site (google.com) is the person's own
    // R101 CARD19 (D2): EXCEPT a document / app the person's own words named as where the result is written (their words, the plan card's row): only that flow (docDest), one way, from the places they named
    if (isUserContentHost(dest) || (destHost && isUserContentHost(destHost))) return foreign.every((l) => c.flows.some((x) => x.docDest === true && x.from === l && x.to === dest))
  } catch {
    /* not a host name (an app key): fine */
  }
  return foreign.every((l) => c.flows.some((x) => (x.from === l || (x.anyRead === true && readSiteLabel(l) && c.sites.get(dest) === 'write')) && x.to === dest && (x.titleOnly !== true || searchTitle)))
}


// ------------------------------------------------------------------------------------------------
// Clearance from the person's own words (the plan card is built from the same words). Page text never reaches here.
// ------------------------------------------------------------------------------------------------

/** Words that ask to change something on a site (quoted content removed first: "add a paragraph that says 'send it'" is not a send). */
export const WRITE_WORDS =/\b(add|append|insert|type|write|edit|update|change|fill|enter|put|create|make|draft|compose|rename|sort|format|move|copy|paste|replace|set|mark|label|archive|star|reply|send|forward|order|buy|book|reserve|apply|register|sign up|submit|upload|import|delete|remove|clear|organi[sz]e|schedule|record|log|note|save|bold|highlight|title|heading|chart|column|row|cell|formula|ajoute[rz]?|écri(?:s|re|vez)|modifie[rz]?|remplis|crée[rz]?|añade|escribe|crea|rellena|hinzufügen|schreib(?:e|en)?|erstelle|aggiungi|scrivi|adicion(?:e|ar)|escrev(?:a|er)|crie)\b/iu
/** Words that ask to look something up on a site (its search / filter fields are the way to do it). */
export const SEARCH_WORDS =/\b(search|find|look (?:up|for)|compare|check|filter|cheapest|lowest|price|prices|browse|recherche[rz]?|cherche[rz]?|busca[r]?|such(?:e|en)|cerca(?:re)?|pesquis(?:e|ar))\b/iu
/** Words that move what was read somewhere else. */
export const FLOW_WORDS =/\b(put|copy|paste|move|transfer|import|export|enter|fill|add|write|summari[sz](?:e|es|ed|ing)|compile|collect|record|log|compare|search|look up|find|use|insert|append|send|forward|share)\b/i

/** With an app in the sentence these also move content: "create a Linear issue from my Notion page", "put it into Notion". */
export const APP_FLOW_WORDS =/\b(from|into|onto|based on|out of|using)\b/i
export const NAMED_SITE =/\b(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,24}\b/gi
/**
 * FIX3 (real run: "fill this form ... email sam.rivera.test@<host>" put `rivera.test` and the address's host on the plan card's CROSS-SITE row): an e-mail address is a mailbox on a mail host, never a site the
 * person named. Every address is blanked (to spaces of the same length, so every index into the words stays) before the places the CARD shows are read from the person's words (namedFlowPairs, directionMarks and
 * the sources reader). Only narrows: fewer places are named. NOT applied to the three clearance reads in clearanceFactsOf (typed sites, receivers, summary targets): the frozen SEAM4 reference
 * (test/guard/reference/task-reference.ts, "do not modernise") still reads the host after the @ there, and seam4-permit.test.ts compares the two.
 */
const EMAIL_ADDRESS = /[\p{L}\p{N}._+%'-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu
export const withoutEmailAddresses = (text: string): string => text.replace(EMAIL_ADDRESS, (m) => ' '.repeat(m.length))
export const FILE_EXT =/\.(pdf|docx?|xlsx?|csv|txt|png|jpe?g|gif|zip|pptx?|md|json|html?|exe|msi|js|ts)$/i

export function stripQuoted(text: string): string {
  return text.replace(/"[^"]*"|“[^”]*”|«[^»]*»/g, ' ')
}

/**
 * R101 CARD8B: one company's own sibling domains. A task that names Notion opens notion.so and the page answers from notion.com / app.notion.com (real run: "Back to my content" on the signed-out page was
 * asked as out of scope). The sibling gets the SAME level the named site has, never more; nothing else is a sibling (an exact registrable domain match only, no suffix games).
 */
export const VENDOR_SIBLINGS:ReadonlyArray<readonly string[]> = [['notion.so', 'notion.com']]

/**
 * R101 CARD8B: places that are ONE company's own hosts for the same service: data read on one and sent to the other leaves nowhere (real Google Flights run: typing "Paris" into the cleared google.com page made
 * the page's own typeahead GET to www.gstatic.com, Google's static host, and it asked as a flow from google.com). An exact pair list, never a provider family (googleusercontent.com / youtube.com host other
 * people's content and are NOT here), never a suffix match.
 */
const SAME_COMPANY_ENDPOINTS: ReadonlyArray<readonly [string, string]> = [['google.com', 'gstatic.com'], ['notion.so', 'notion.com']]
export function sameCompanyEndpoint(a: string, b: string): boolean {
  return SAME_COMPANY_ENDPOINTS.some(([x, y]) => (a === x && b === y) || (a === y && b === x))
}

export function registrableSite(urlOrHost: string, etld: (u: string) => string): string {
  if (!urlOrHost) return ''
  const s = /^[a-z]+:\/\//i.test(urlOrHost) ? urlOrHost : `https://${urlOrHost}`
  return etld(s)
}

export interface ClearanceInput {
  /** The person's own messages for this task (never page text). */
  messages: readonly string[]
  /** Sites the person's words name and the plan sites they confirmed (origins). */
  sites: readonly string[]
  /** The intent reader's kind and classes for the task. */
  kind: string
  classes: readonly string[]
  etld: (url: string) => string
  /** R101 CARD7: the apps connected right now (names the person's words can match). */
  apps?: readonly ConnectedApp[]
}

/** R101 CARD5: the flows the person's own words name, as pairs of registrable sites in the order they wrote them (the plan card shows one row per pair; the person can turn it to Ask or Block). */
/** R101 ENGINE4: the destination key of the "search the web using details from <place>" flow (a general web-search destination, any engine: the dispatcher judges the address). */
export const WEB_SEARCH_DEST = 'web:search'
/** the key of "any private place this task reads" (the words name a place by a noun only: "my email", "my inbox") */
export const ANY_PRIVATE_PLACE = 'private:any'
/** the key of "a file the person gave or has" */
export const LOCAL_FILE_PLACE = 'local:file'
/** R101 ENGINE5a (S6): the key of "a source of this KIND" (`private:mail`, `private:calendar`, `private:contacts`, `private:documents`, `private:accounts`): the words named a place by a noun only */
export const KIND_PLACE_PREFIX = 'private:'

const KIND_APP_WORDS: ReadonlyArray<readonly [string, RegExp]> = [
  ['mail', /mail|inbox|imap|outlook|proton|fastmail/],
  ['calendar', /calendar|gcal|schedul/],
  ['contacts', /contact|crm|hubspot|salesforce|pipedrive|zoho/],
  ['documents', /drive|docs?\b|notion|dropbox|onedrive|sharepoint|evernote|confluence|notes?\b|files?\b|sheets?\b/],
  ['work', /track|issue|ticket|backlog|board|repo/], // R101 ENGINE5b (F6): an issue tracker / a code repository connected app
]

/** The KINDS of place a private source can be (a connected app by its name, a file, a signed-in page: "accounts" and, by its host, mail): the kind rows of the plan card cover only these. Pure. */
export function placeKindsOf(kind: string, site: string): string[] {
  const s = site.toLowerCase()
  const out = new Set<string>()
  if (kind === 'file') out.add('documents')
  if (kind === 'page') out.add('accounts')
  if (kind === 'connector' || kind === 'page') {
    const name = s.replace(/^mcp:/, '')
    for (const [k, re] of KIND_APP_WORDS) if (re.test(name)) out.add(k)
  }
  return [...out]
}

/**
 * R101 ENGINE4: where the details of "look it up on the web using ..." come FROM, as flow keys: a connected app (`mcp:<slug>`), a site by its registrable domain, a file, or any private place. Only the person's own words
 * (never page text), only a place marked as a source ("in my Gmail", not "search the web for Gmail pricing"), never a sensitive site, never the vault.
 */
export function webSearchFlowSources(words: string, etld: (url: string) => string, apps: readonly ConnectedApp[] = []): Array<{ from: string; web: true | 'any'; data?: string[] }> {
  const asked = webSearchAsked(words)
  if (!asked) return []
  // agent review round 2 (RULED 19 Dec 2026 by the team): the apps and addresses a flow can come from are read only from the words that tie the data to the lookup (policy/intent.ts webSearchAsked),
  // never from a step of its own ("look at shop.example first"); no tying words = no place
  words = asked.text
  if (!words) return []
  const out = new Map<string, { from: string; web: true | 'any' }>()
  const low = words.toLowerCase()
  const add = (from: string, web: true | 'any' = true): void => {
    if (from && !out.has(from)) out.set(from, { from, web })
  }
  const okSite = (k: string): boolean => !!k && !sensitiveCategoryOfUrl(`https://${k}/`)
  for (const o of asked.sites) {
    const k = registrableSite(o, etld)
    if (okSite(k)) add(k)
  }
  if (apps.length > 0) for (const x of appsNamedAt(words, apps)) if (markedAsSource(low, x.index)) add(appSite(x.app.slug))
  for (const m of withoutEmailAddresses(words).matchAll(NAMED_SITE)) {
    if (FILE_EXT.test(m[0]) || !markedAsSource(low, m.index ?? 0)) continue
    const k = registrableSite(m[0], etld)
    if (okSite(k)) add(k)
  }
  if (asked.files) add(LOCAL_FILE_PLACE)
  // a noun only ("my email", "my inbox") names no concrete place: it stands for any private place of the run, but only when no concrete place (app, site, file) was named
  // R101 ENGINE5a (S6): bound to the KIND the person named ("my mail" = a source of mail), "any private place" only when they said so in words
  // R101 ENGINE5b (F2): "the invoice in my mail" names a file-like noun AND a kind of place; a file word alone must not hide the kind the person named ("my mail"), so the kind row is added next to the file row
  if (asked.generic && (out.size === 0 || (out.size === 1 && out.has(LOCAL_FILE_PLACE)))) {
    if (asked.anyPrivate) add(ANY_PRIVATE_PLACE, 'any')
    else for (const k of asked.kinds) add(`${KIND_PLACE_PREFIX}${k}`, 'any')
  }
  // agent review round 2 (RULED 19 Dec 2026 by the team): the kinds of data the person named for the search ride on each row (device only; nothing reads them yet)
  const data = asked.data ?? []
  return [...out.values()].map((x) => (data.length > 0 ? { ...x, data: [...data] } : x))
}

/** Agent review round 2: the kinds of data named per web-search source of the person's words (device only, for clearanceOf; the permit record carries only `webFrom`) */
export function webSearchDataOf(i: ClearanceInput): Map<string, string[]> {
  const out = new Map<string, string[]>()
  if (i.kind === 'chat') return out
  for (const s of webSearchFlowSources(stripQuoted(i.messages.join('\n')), i.etld, i.apps ?? [])) if (s.data && s.data.length > 0) out.set(s.from, s.data)
  return out
}

/**
 * R101 ENGINE4 rule 4 for the web-search flow: every private source the run holds is a place the person's accepted row covers, and the destination is a general web-search destination (the caller decides that
 * from the address). The vault, the clipboard, the tab list, text typed into a site and any sensitive site are never covered; a file source needs the file place; a page / connector source needs its own key
 * or "any private place". Pure.
 */
export function webSearchCovers(c: Clearance, sources: ReadonlyArray<{ kind: string; site: string }>, destIsSearchEngine: boolean): boolean {
  if (!destIsSearchEngine || sources.length === 0) return false
  const rows = c.flows.filter((f) => f.to === WEB_SEARCH_DEST && f.webSearch === true)
  if (rows.length === 0) return false
  const any = rows.some((f) => f.from === ANY_PRIVATE_PLACE)
  return sources.every((s) => {
    if (s.kind === 'vault' || s.kind === 'clipboard' || s.kind === 'tabs' || s.kind === 'typed_into' || s.kind === 'pasted' || s.kind === 'other') return false
    if (/^https?:|^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(s.site) && sensitiveCategoryOfUrl(/^https?:/i.test(s.site) ? s.site : `https://${s.site}/`)) return false
    if (s.kind === 'file') return any || rows.some((f) => f.from === LOCAL_FILE_PLACE) || rows.some((f) => f.from === `${KIND_PLACE_PREFIX}documents`)
    if (any) return true
    const kinds = placeKindsOf(s.kind, s.site)
    return rows.some((f) => f.from === s.site || kinds.some((k) => f.from === `${KIND_PLACE_PREFIX}${k}`))
  })
}

export function namedFlowPairs(messages: readonly string[], etld: (url: string) => string, apps: readonly ConnectedApp[] = []): Array<{ a: string; b: string; oneWay?: boolean; web?: true | 'any' }> {
  const text = messages.join(String.fromCharCode(10))
  const typed = (withoutEmailAddresses(text).match(NAMED_SITE) ?? []).filter((h) => !FILE_EXT.test(h))
  // R101 CARD7: a connected app the person names is a place like a site (`mcp:<app>`), in the order they wrote them
  const atApps = apps.length > 0 ? appsNamedAt(stripQuoted(text), apps) : []
  const inApps = atApps.map((x) => x.app)
  const places: Array<{ key: string; at: number }> = []
  for (const m of withoutEmailAddresses(text).matchAll(NAMED_SITE)) if (!FILE_EXT.test(m[0])) places.push({ key: registrableSite(m[0], etld), at: m.index ?? 0 })
  for (const x of atApps) places.push({ key: appSite(x.app.slug), at: x.index })
  const named = [...new Set(places.sort((p, q) => p.at - q.at).map((p) => p.key).filter(Boolean))].slice(0, 4)
  void typed
  const out: Array<{ a: string; b: string; oneWay?: boolean; web?: true | 'any' }> = []
  const bare = stripQuoted(text)
  if (named.length >= 2 && (FLOW_WORDS.test(bare) || (inApps.length > 0 && APP_FLOW_WORDS.test(bare)))) {
    for (let x = 0; x < named.length; x++) for (let y = x + 1; y < named.length; y++) out.push({ a: named[x]!, b: named[y]! })
  }
  // R101 CARD19 (D2): the same one-way flows clearanceOf makes for a document / app the words write into: "Write what it finds on <sources> into <destination>", one row per source, shown before Run
  if (FLOW_WORDS.test(bare)) {
    for (const dst of docDestinationsIn(bare, etld)) {
      for (const from of named) if (from !== dst && !from.startsWith('mcp:') && !sensitiveCategoryOfUrl(`https://${from}/`) && !out.some((p) => p.a === from && p.b === dst)) out.push({ a: from, b: dst, oneWay: true })
    }
  }
  // R101 ENGINE4: "look it up on the web using details from <place>": one row per place the words name (or one "any private place" row), shown before Run
  for (const s of webSearchFlowSources(bare, etld, apps)) out.push({ a: s.from, b: WEB_SEARCH_DEST, oneWay: true, web: s.web })
  return out
}

/** R101 CARD9B: the places a sentence marks as where the data comes FROM ("from X", "out of X") and where it goes ("into X", "onto X"), read from the person's own words only. */
export function directionMarks(words: string, etld: (url: string) => string, apps: readonly ConnectedApp[]): { src: Set<string>; dst: Set<string> } {
  const src = new Set<string>()
  const dst = new Set<string>()
  const SRC = /(?:\bfrom|\bout of)\s+(?:\S+\s+){0,3}$/i
  const DST = /(?:\binto|\bonto)\s+(?:\S+\s+){0,3}$/i
  void SRC
  void DST
  const mark = (key: string, at: number): void => {
    if (!key) return
    // the marker nearest to the place wins ("from ebay.com into ikea.com": ikea is marked by "into", not by the earlier "from")
    const pre = words.slice(Math.max(0, at - 48), at)
    let best: { kind: 'src' | 'dst'; at: number } | undefined
    for (const [kind, re] of [['src', /\b(?:from|out of)\b/gi], ['dst', /\b(?:into|onto)\b/gi]] as const) {
      for (const m of pre.matchAll(re)) {
        const after = pre.slice((m.index ?? 0) + m[0].length).trim().split(/\s+/).filter(Boolean).length
        if (after <= 3 && (!best || (m.index ?? 0) > best.at)) best = { kind, at: m.index ?? 0 }
      }
    }
    if (best?.kind === 'src') src.add(key)
    else if (best?.kind === 'dst') dst.add(key)
  }
  for (const m of withoutEmailAddresses(words).matchAll(NAMED_SITE)) if (!FILE_EXT.test(m[0])) mark(registrableSite(m[0], etld), m.index ?? 0)
  if (apps.length > 0) for (const x of appsNamedAt(words, apps)) mark(appSite(x.app.slug), x.index)
  return { src, dst }
}


/**
 * The typed facts the clearance is decided from (SEAM4, group 5): what the person's words say, read on the device. Sites are registrable names (or `mcp:<app>`), the rest booleans: no sentence,
 * no quoted content, no address path leaves. The decision is `decideClearance` below.
 */
export interface ClearanceFacts {
  v: 1
  /** the task is small talk: nothing is cleared */
  chat: boolean
  /** words that ask to change something / look something up / move what was read / change something in an app */
  writeWords: boolean
  searchWords: boolean
  flowWords: boolean
  appFlowWords: boolean
  changeAsked: boolean
  /** the kinds of action the intent reader found (class names) */
  classes: string[]
  /** registrable sites the intent reader found, then the sites typed in the words (first occurrence kept) */
  sites: string[]
  /** registrable sites typed in the words */
  typed: string[]
  /** connected apps the words name */
  apps: Array<{ slug: string; readOnly: boolean }>
  /** places the words mark as where data comes FROM / goes INTO */
  marks: { src: string[]; dst: string[] }
  /** places a moving verb points at */
  receivers: string[]
  /** shared-content hosts the words name by a product name after a moving verb */
  docDests: string[]
  /** of the typed sites, the ones in a sensitive category */
  sensitive: string[]
  /** sites typed right after "a summary to / on ..." (with repeats, in order) */
  summaryTo: string[]
  /** where the details of "look it up on the web using ..." come from */
  webFrom: string[]
}

/** DEVICE: today's reading of `clearanceOf`'s inputs, one field per read of the words. No decision. */
export function clearanceFactsOf(i: ClearanceInput): ClearanceFacts {
  const empty: ClearanceFacts = { v: 1, chat: true, writeWords: false, searchWords: false, flowWords: false, appFlowWords: false, changeAsked: false, classes: [], sites: [], typed: [], apps: [], marks: { src: [], dst: [] }, receivers: [], docDests: [], sensitive: [], summaryTo: [], webFrom: [] }
  if (i.kind === 'chat') return empty
  const words = stripQuoted(i.messages.join('\n'))
  // the sites the intent reader found and the plan's sites, plus any address the person typed ("sheets.google.com", "on ikea.com")
  const typedSites = (i.messages.join('\n').match(NAMED_SITE) ?? []).filter((h) => !FILE_EXT.test(h))
  const sites = [...new Set([...i.sites, ...typedSites].map((o) => registrableSite(o, i.etld)).filter(Boolean))]
  const typed = [...new Set(typedSites.map((h) => registrableSite(h, i.etld)).filter(Boolean))]
  // R101 CARD7: a connected app the person's words name is cleared like a site
  const appsNamed = i.apps && i.apps.length > 0 ? appsNamedIn(words, i.apps) : []
  const marks = directionMarks(words, i.etld, i.apps ?? [])
  const receivers = new Set<string>()
  for (const m of words.matchAll(NAMED_SITE)) {
    if (FILE_EXT.test(m[0])) continue
    if (/\b(?:put|copy|paste|move|transfer|import|export|enter|fill|write|insert|append|send|forward|share|add)\b/i.test(words.slice(Math.max(0, (m.index ?? 0) - 70), m.index))) receivers.add(registrableSite(m[0], i.etld))
  }
  const summaryTo: string[] = []
  for (const m of words.matchAll(NAMED_SITE)) {
    if (FILE_EXT.test(m[0])) continue
    const before = words.slice(Math.max(0, (m.index ?? 0) - 90), m.index)
    if (!SUMMARY_TO_SITE.test(before)) continue
    summaryTo.push(registrableSite(m[0], i.etld))
  }
  return {
    v: 1,
    chat: false,
    writeWords: WRITE_WORDS.test(words),
    searchWords: SEARCH_WORDS.test(words),
    flowWords: FLOW_WORDS.test(words),
    appFlowWords: APP_FLOW_WORDS.test(words),
    changeAsked: APP_CHANGE_WORDS.test(words),
    classes: [...i.classes],
    sites,
    typed,
    apps: appsNamed.map((a) => ({ slug: a.slug, readOnly: a.readOnly === true })),
    marks: { src: [...marks.src], dst: [...marks.dst] },
    receivers: [...receivers],
    docDests: docDestinationsIn(words, i.etld),
    sensitive: typed.filter((s) => !!sensitiveCategoryOfUrl(`https://${s}/`)),
    summaryTo,
    webFrom: webSearchFlowSources(words, i.etld, i.apps ?? []).map((s) => s.from),
  }
}


const MOVING_VERBS = /\b(?:put|copy|paste|move|transfer|import|export|enter|fill|write|insert|append|send|share|add|save|record|log|create|make|list|store|note)\b/
/**
 * R101 CARD19 (D2): the shared-content sites (a document / spreadsheet / slides app) the person's words name by the product's own name right after a moving verb ("put the result in a new Google Sheet"),
 * as registrable sites. The names are the intent reader's own known-site table; nothing here knows a vendor.
 */
export function docDestinationsIn(words: string, etld: (url: string) => string): string[] {
  const norm = ` ${normalizeIntentText(words).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `
  const out = new Set<string>()
  for (const s of KNOWN_SITES) {
    let host = ''
    try {
      host = new URL(s.origin).hostname
    } catch {
      continue
    }
    let uc = false
    try {
      uc = isUserContentHost(host)
    } catch {
      uc = false
    }
    if (!uc) continue
    for (const n of s.names) {
      const at = norm.indexOf(` ${n} `)
      if (at < 0) continue
      if (MOVING_VERBS.test(norm.slice(Math.max(0, at - 70), at))) out.add(registrableSite(s.origin, etld))
    }
  }
  return [...out].filter(Boolean)
}
