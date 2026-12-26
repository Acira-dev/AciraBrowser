import { tr, listFacts } from '../../ui/tr'
// SPDX-License-Identifier: AGPL-3.0-only
// "Import from your old browser": the shapes and wording of the `import.hub` channel (desktop/import-hub in the browser shell). Everything the panel receives is
// normalised here, so a malformed answer (an older shell, a test double) is treated as "not available" instead of crashing the section. Only counts and names
// are ever shown: the shell never sends a password, a cookie value or a folder path.

export type HubCategory = 'bookmarks' | 'history' | 'searchEngines' | 'passwords' | 'cookies' | 'tabs' | 'extensions'

export interface HubOffers {
  bookmarks: boolean
  history: boolean
  searchEngines: boolean
  passwords: boolean
  cookies: boolean
  tabs: boolean
  extensions: boolean
  addresses: boolean
}
export interface HubSource {
  id: string
  name: string
  email?: string
  picture?: string
  offers: HubOffers
}
export interface HubBrowser {
  browser: string
  family: 'chromium' | 'firefox'
  sources: HubSource[]
}
export interface HubScan {
  platform: string
  browsers: HubBrowser[]
  profiles: Array<{ id: string; name: string }>
  activeProfileId: string
  ai: { claudeCode: boolean; codex: boolean }
  notes: string[]
}
export interface HubPreviewCategory {
  count?: number
  total?: number
  readable?: number
  appBound?: number
  skipped?: number
  pinned?: number
  groups?: number
  installable?: number
  listed?: number
  note?: string
}
export interface HubPreview {
  source: { id: string; browser: string; name: string }
  categories: Partial<Record<string, HubPreviewCategory>>
  warnings: string[]
}
export interface HubExtension {
  id: string
  name: string
  storeUrl: string
  installable: boolean
}
export interface HubResult {
  category: string
  status: string
  count: number
  skipped: number
  appBound: number
  message: string
  items: HubExtension[]
}
/** IMP-1: a site the person uses a lot that they still have to sign in to after the import (addresses and counts only). */
export interface SignInSite {
  host: string
  loginUrl: string
  visits: number
  why: 'saved_login' | 'login_page' | 'known'
}
export interface HubBatch {
  batchId: string | null
  sourceId: string
  browser: string
  name: string
  profileName: string
  error: string
  results: HubResult[]
  signInSites: SignInSite[]
}
export interface HubRun {
  batches: HubBatch[]
  file?: string
  canTrash?: boolean
}

const record = (value: unknown): Record<string, unknown> | undefined => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined)
const text = (value: unknown, max = 200) => (typeof value === 'string' ? value.slice(0, max) : '')
const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0)
const list = (value: unknown) => (Array.isArray(value) ? value : [])

export function normalizeScan(raw: unknown): HubScan | undefined {
  const input = record(raw)
  if (!input || !Array.isArray(input.browsers)) return undefined
  const browsers: HubBrowser[] = []
  for (const item of input.browsers) {
    const browser = record(item)
    if (!browser || !text(browser.browser)) continue
    const sources: HubSource[] = []
    for (const entry of list(browser.sources)) {
      const source = record(entry)
      const offers = record(source?.offers)
      if (!source || !text(source.id, 64) || !offers) continue
      const flag = (key: keyof HubOffers) => offers[key] === true
      sources.push({
        id: text(source.id, 64),
        name: text(source.name, 120) || text(browser.browser),
        ...(text(source.email) ? { email: text(source.email) } : {}),
        ...(typeof source.picture === 'string' && source.picture.startsWith('data:image/png;base64,') ? { picture: source.picture } : {}),
        offers: { bookmarks: flag('bookmarks'), history: flag('history'), searchEngines: flag('searchEngines'), passwords: flag('passwords'), cookies: flag('cookies'), tabs: flag('tabs'), extensions: flag('extensions'), addresses: flag('addresses') },
      })
    }
    if (sources.length) browsers.push({ browser: text(browser.browser, 40), family: browser.family === 'firefox' ? 'firefox' : 'chromium', sources })
  }
  const ai = record(input.ai)
  return {
    platform: text(input.platform, 20),
    browsers,
    profiles: list(input.profiles).flatMap((p) => { const r = record(p); return r && text(r.id, 80) ? [{ id: text(r.id, 80), name: text(r.name, 80) || 'Profile' }] : [] }),
    activeProfileId: text(input.activeProfileId, 80),
    ai: { claudeCode: ai?.claudeCode === true, codex: ai?.codex === true },
    notes: list(input.notes).map((n) => text(n, 300)).filter(Boolean).slice(0, 4),
  }
}

export function normalizePreview(raw: unknown): HubPreview | undefined {
  const input = record(raw)
  const source = record(input?.source)
  const categories = record(input?.categories)
  if (!input || !source || !categories) return undefined
  const out: Partial<Record<string, HubPreviewCategory>> = {}
  for (const [key, value] of Object.entries(categories)) {
    const c = record(value)
    if (!c) continue
    out[key] = {
      ...(c.count !== undefined ? { count: count(c.count) } : {}), ...(c.total !== undefined ? { total: count(c.total) } : {}), ...(c.readable !== undefined ? { readable: count(c.readable) } : {}),
      ...(c.appBound !== undefined ? { appBound: count(c.appBound) } : {}), ...(c.skipped !== undefined ? { skipped: count(c.skipped) } : {}), ...(c.pinned !== undefined ? { pinned: count(c.pinned) } : {}),
      ...(c.groups !== undefined ? { groups: count(c.groups) } : {}), ...(c.installable !== undefined ? { installable: count(c.installable) } : {}), ...(c.listed !== undefined ? { listed: count(c.listed) } : {}),
      ...(text(c.note, 600) ? { note: text(c.note, 600) } : {}),
    }
  }
  return { source: { id: text(source.id, 64), browser: text(source.browser, 40), name: text(source.name, 120) }, categories: out, warnings: list(input.warnings).map((w) => text(w, 200)).filter(Boolean) }
}

const normalizeExtensions = (value: unknown): HubExtension[] =>
  list(value).flatMap((item) => {
    const e = record(item)
    return e && text(e.id, 40) ? [{ id: text(e.id, 40), name: text(e.name, 120) || text(e.id, 40), storeUrl: typeof e.storeUrl === 'string' && /^https:\/\//.test(e.storeUrl) ? e.storeUrl.slice(0, 300) : '', installable: e.installable === true }] : []
  })

/** Only well-formed https / http sites without credentials, at most eight: the list comes from the person's own history, but it is still shown as data. */
export function normalizeSignInSites(raw: unknown): SignInSite[] {
  return list(raw).flatMap((item) => {
    const x = record(item)
    if (!x) return []
    const host = text(x.host, 120).toLowerCase()
    const url = text(x.loginUrl, 300)
    let ok = false
    try {
      const u = new URL(url)
      ok = (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password && u.hostname === host
    } catch {
      ok = false
    }
    if (!host || !/^[a-z0-9.-]+$/.test(host) || !ok) return []
    const why: SignInSite['why'] = x.why === 'saved_login' ? 'saved_login' : x.why === 'login_page' ? 'login_page' : 'known'
    return [{ host, loginUrl: url, visits: count(x.visits), why }]
  }).slice(0, 8)
}

/**
 * The ONE message "Sign me in" sends, in the person's own name (they pressed the button). Fixed words plus the sign-in addresses from their own history.
 * It asks for exactly the existing hand-off: open each sign-in page, use the saved login with Windows Hello when there is one, otherwise let the person
 * type it and hand back. The agent is told it never types a password it was not given.
 */
export function signMeInMessage(sites: readonly SignInSite[]): string {
  const lines = sites.map((s, i) => `${i + 1}. ${s.loginUrl}`)
  return [
    tr("pn.import.wizardmodel.helpMeSignInAgain"),
    ...lines,
    tr("pn.import.wizardmodel.forEachOneOpenIts"),
  ].join('\n')
}

export function normalizeRun(raw: unknown): HubRun | undefined {
  const input = record(raw)
  if (!input || !Array.isArray(input.batches)) return undefined
  const batches: HubBatch[] = input.batches.flatMap((item) => {
    const b = record(item)
    if (!b) return []
    const results: HubResult[] = list(b.results).flatMap((r) => {
      const x = record(r)
      return x && text(x.category, 40) ? [{ category: text(x.category, 40), status: text(x.status, 40), count: count(x.count), skipped: count(x.skipped), appBound: count(x.appBound), message: text(x.message, 900) || text(x.error, 300), items: normalizeExtensions(x.items) }] : []
    })
    return [{ batchId: typeof b.batchId === 'string' ? b.batchId : null, sourceId: text(b.sourceId, 64), browser: text(b.browser, 40), name: text(b.name, 120), profileName: text(b.profileName, 80), error: text(b.error, 300), results, signInSites: normalizeSignInSites(b.signInSites) }]
  })
  return { batches, ...(typeof input.file === 'string' ? { file: text(input.file, 200) } : {}), ...(input.canTrash === true ? { canTrash: true } : {}) }
}

export const CATEGORY_INFO: Array<{ id: HubCategory; label: string; hint: string }> = [
  { id: 'bookmarks', label: tr("browsermenu.bookmarks"), hint: tr("pn.import.wizardmodel.foldersAndTheBookmarksBar") },
  { id: 'history', label: tr("browsermenu.history"), hint: tr("pn.import.wizardmodel.recentPagesSoTheAddress") },
  { id: 'searchEngines', label: tr("searchEngines.searchEngines"), hint: tr("pn.import.wizardmodel.yourDefaultSearchEngineWhen") },
  { id: 'passwords', label: tr("pwp.savedPasswords"), hint: tr("pn.import.wizardmodel.passwordsHint") },
  { id: 'cookies', label: tr("pn.import.wizardmodel.signedInSitesCookies"), hint: tr("pn.import.wizardmodel.keepsYouSignedInWhere") },
  { id: 'tabs', label: tr("pn.import.wizardmodel.openTabsPinnedTabsAnd"), hint: tr("pn.import.wizardmodel.theyComeOverClosedAs") },
  { id: 'extensions', label: tr("taskmanager.legend.extensions"), hint: tr("pn.import.wizardmodel.extensionsHint") },
]

export const DEFAULT_CATEGORIES: HubCategory[] = ['bookmarks', 'history', 'searchEngines', 'passwords', 'cookies', 'tabs']

export const CATEGORY_LABEL: Record<string, string> = { ...Object.fromEntries(CATEGORY_INFO.map((c) => [c.id, c.label])), addresses: tr('pn.import.wizardmodel.addresses'), preferences: tr("nativeCore.defaultSearchEngine"), favorites: tr("setup.kind.favorites"), spaces: tr("setup.kind.spaces") }

/** Always shown above the choices, with or without another browser on this PC: what comes over and, plainly, what cannot. */
export const HUB_COVERAGE_COMES = tr("pn.import.wizardmodel.comesOverBookmarksHistoryAnd")
export const HUB_COVERAGE_NOT = tr("pn.import.wizardmodel.cannotComeOver")
/** Only true of Windows (Chrome 127 and newer seal their passwords and cookies there with app-bound encryption): shown there, not on a Mac or Linux. */
export const HUB_COVERAGE_WINDOWS = tr("pn.import.wizardmodel.windowsAppBound")

/** Plain words for one preview category, honest about what cannot be read. */
export function previewLine(id: string, c: HubPreviewCategory | undefined): string {
  if (!c) return tr("pn.import.wizardmodel.nothingToImport")
  const n = (id: Parameters<typeof tr>[0], v: number | undefined): string => tr(id, { count: v ?? 0 })
  switch (id) {
    case 'passwords':
      return `${n('pn.n.passwordsReadable', c.readable)}${c.appBound ? tr("pn.import.wizardmodel.theBrowserSAppBound", { count: c.appBound }) : ''}`
    case 'cookies':
      return `${n('pn.n.cookiesReadable', c.readable)}${c.appBound ? tr("pn.import.wizardmodel.sealedByTheBrowserS", { appBound: c.appBound }) : ''}`
    case 'tabs':
      return `${n('pn.n.tab', c.count)}${c.pinned ? `, ${n('pn.n.pinned', c.pinned)}` : ''}${c.groups ? `, ${n('pn.n.group', c.groups)}` : ''}${c.note ? `. ${c.note}` : ''}`
    case 'extensions':
      return `${n('pn.n.extension', c.count)}${c.installable ? tr("pn.import.wizardmodel.installableFromTheChromeWeb", { installable: c.installable }) : ''}`
    case 'bookmarks':
      return `${n('pn.n.newBookmark', c.count)}${c.skipped ? tr("pn.import.wizardmodel.alreadyHereOrNotWeb", { skipped: c.skipped }) : ''}`
    case 'history':
      return `${n('pn.n.newPage', c.count)}${c.skipped ? tr("pn.import.wizardmodel.alreadyHere", { skipped: c.skipped }) : ''}`
    default:
      return n('pn.n.item', c.count)
  }
}

/** One result line. The shell composes the honest message for passwords and cookies; the rest is counted here. */
export function resultLine(r: HubResult): string {
  if (r.message) return r.message
  if (r.status === 'failed') return tr("pn.import.wizardmodel.thisDidNotWorkTry")
  if (r.status === 'unavailable') return tr("pn.import.wizardmodel.thisBrowserProfileHasNothing")
  const bits = [tr('pn.n.imported', { count: r.count })]
  if (r.skipped) bits.push(tr("pn.import.wizardmodel.skippedAlreadyHereOrNot", { skipped: r.skipped }))
  return listFacts(bits)
}

export const PASSWORD_FILE_NOTE = tr("pn.import.wizardmodel.forPasswordsThisBrowserSeals")
