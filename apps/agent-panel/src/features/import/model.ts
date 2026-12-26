import { tr, listFacts } from '../../ui/tr'
import { agoWords } from '../../ui/units'
// SPDX-License-Identifier: AGPL-3.0-only
// Import (F28): browser data (bookmarks + history through the browser's own importer) and a passwords CSV (through the browser's
// hardened passwords import: native file picker, one-shot token, counts). Only counts reach this panel, never a password or a row.

export interface ImportSource {
  id: string
  name: string
}

export function normalizeSources(raw: unknown): ImportSource[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray((raw as { sources?: unknown }).sources) ? (raw as { sources: unknown[] }).sources : []
  return list
    .filter((s): s is ImportSource => !!s && typeof s === 'object' && typeof (s as ImportSource).id === 'string' && typeof (s as ImportSource).name === 'string')
    .map((s) => ({ id: s.id, name: s.name }))
}

/** The engines Acira offers (the browser's own `searchEngine` setting); the import never invents another one. */
export type SearchEngineId = 'google' | 'duckduckgo' | 'bing'
const ENGINE_NAMES: Readonly<Record<SearchEngineId, string>> = { google: 'Google', duckduckgo: 'DuckDuckGo', bing: 'Bing' }

export interface BrowserImportResult {
  /** Bookmarks, folders and history entries added. */
  imported: number
  skipped: number
  failed: string[]
  /** How many Acira settings the import applied (the default search engine, bookmarks bar). Absent when none. */
  settings?: number
  /** The engine that was applied. Absent when the other browser's default was not one Acira offers. */
  searchEngine?: SearchEngineId
  /** The other browser's default engine, by name, when Acira does not offer it (the setting was left alone). */
  unsupportedSearchEngine?: string
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0)

export function normalizeBrowserResult(raw: unknown): BrowserImportResult {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const engine = typeof r.searchEngine === 'string' && Object.hasOwn(ENGINE_NAMES, r.searchEngine) ? (r.searchEngine as SearchEngineId) : undefined
  const unsupported = typeof r.unsupportedSearchEngine === 'string' && r.unsupportedSearchEngine.trim() ? r.unsupportedSearchEngine.trim().slice(0, 60) : undefined
  return {
    imported: num(r.imported),
    skipped: num(r.skipped),
    failed: Array.isArray(r.failed) ? r.failed.filter((x): x is string => typeof x === 'string') : [],
    ...(num(r.settings) > 0 ? { settings: num(r.settings) } : {}),
    ...(engine ? { searchEngine: engine } : {}),
    ...(unsupported ? { unsupportedSearchEngine: unsupported } : {}),
  }
}

export function browserResultText(result: BrowserImportResult): string {
  const base = tr("pn.import.model.importedImportedPluralOneBookmark", { imported: result.imported, skipped: result.skipped })
  const engine = result.searchEngine
    ? tr("pn.import.model.searchEngineSetToLike", { searchEngine: ENGINE_NAMES[result.searchEngine] })
    : result.unsupportedSearchEngine
      ? tr("pn.import.model.theOtherBrowserSearchesWith", { unsupportedSearchEngine: result.unsupportedSearchEngine })
      : ''
  const text = base + engine
  return result.failed.length ? tr("pn.import.model.couldNotRead", { text: text, join: listFacts(result.failed) }) : text
}

/** The browsers behind a list of sources: "Chrome - Person 1" is Chrome; a profile named like its browser ("Opera") is that browser. In first-seen order. */
export function foundBrowsers(sources: readonly ImportSource[]): string[] {
  const seen = new Set<string>()
  for (const s of sources) {
    const browser = s.name.split(' - ')[0]!.trim()
    if (browser) seen.add(browser)
  }
  return [...seen]
}

export const foundBrowsersText = (browsers: readonly string[]): string => tr("pn.import.model.foundOnThisPc", { join: listFacts(browsers) })

export interface CsvPreview {
  token: string
  name: string
  total: number
  fresh: number
  update: number
  same: number
  skipped: number
  /** How many of the logins to import come with a 2FA (TOTP) key. Absent when none. */
  withTotp?: number
}

export type CsvPreviewResult = { kind: 'preview'; preview: CsvPreview } | { kind: 'cancelled' } | { kind: 'error'; message: string }

export function normalizeCsvPreview(raw: unknown): CsvPreviewResult {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  if (r.cancelled === true) return { kind: 'cancelled' }
  if (typeof r.unreadable === 'string') return { kind: 'error', message: r.unreadable.slice(0, 200) }
  const error = r.error && typeof r.error === 'object' ? (r.error as { message?: unknown }).message : undefined
  if (typeof error === 'string') return { kind: 'error', message: error.slice(0, 200) }
  if (typeof r.token !== 'string') return { kind: 'error', message: tr("pn.import.ImportWizard.thatFileCouldNotBe") }
  return {
    kind: 'preview',
    preview: { token: r.token, name: typeof r.name === 'string' ? r.name : 'passwords.csv', total: num(r.total), fresh: num(r.new), update: num(r.update), same: num(r.same), skipped: num(r.skipped), ...(num(r.withTotp) > 0 ? { withTotp: num(r.withTotp) } : {}) },
  }
}

/** How many passwords the import would add or change. */
export const willImport = (p: CsvPreview): number => p.fresh + p.update

export function previewText(p: CsvPreview): string {
  const counts = tr('pn.import.model.csvCounts', { fresh: p.fresh, update: p.update, same: p.same, skipped: p.skipped })
  const twoFactor = p.withTotp ? tr("pn.import.model.comeWithA2faKey", { withTotp: p.withTotp }) : ''
  return `${p.name}: ${counts}.${twoFactor}`
}

export interface CsvApplyResult {
  imported: number
  skipped: number
  withTotp?: number
}

export function normalizeApply(raw: unknown, preview: CsvPreview): CsvApplyResult {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return { imported: num(r.added) + num(r.updated), skipped: preview.same + preview.skipped + num(r.failed), ...(num(r.withTotp) > 0 ? { withTotp: num(r.withTotp) } : {}) }
}

export function applyText(result: CsvApplyResult): string {
  const twoFactor = result.withTotp ? tr("pn.import.model.cameWithA2faKey", { withTotp: result.withTotp }) : ''
  return tr("pn.import.model.importedImportedPluralOnePassword", { imported: result.imported, skipped: result.skipped, twoFactor: twoFactor })
}

export const FILE_WARNING = tr("pn.import.model.theFileHoldsYourPasswords")
export const HOW_TO_EXPORT = tr("pn.import.model.inChromeOrEdgeSettings")

// ---------------------------------------------------------------------------------------------------------------------------------
// Guided export: exact steps for each browser. The pages are internal browser addresses (chrome://, edge://, ...): other browsers cannot be sent
// there by a link, so the guide shows the address with a Copy button to paste into that browser's address bar.
// File names are what each browser writes by default; the main process recognises the same names when it looks in Downloads
// (desktop/agent/vault-fill.cjs findExports).
// ---------------------------------------------------------------------------------------------------------------------------------
export type ExportBrowserId = 'chrome' | 'edge' | 'brave' | 'firefox'

export interface ExportGuide {
  id: ExportBrowserId
  name: string
  /** Pasted into that browser's own address bar. */
  address: string
  steps: string[]
  /** What the browser calls the file. */
  fileName: string
}

export const EXPORT_GUIDES: readonly ExportGuide[] = [
  {
    id: 'chrome',
    name: 'Chrome',
    address: 'chrome://password-manager/settings',
    fileName: tr("pn.import.model.chromePasswordsCsv"),
    steps: [
      tr("pn.import.model.openChromeClickItsAddress"),
      tr("pn.import.model.findExportPasswordsAndClick"),
      tr("pn.import.model.windowsAsksForYourPin"),
      tr("pn.import.model.saveTheFileAsChrome"),
      tr("pn.import.model.comeBackHereAndChoose7"),
    ],
  },
  {
    id: 'edge',
    name: 'Edge',
    address: 'edge://wallet/passwords',
    fileName: tr("pn.import.model.microsoftEdgePasswordsCsv"),
    steps: [
      tr("pn.import.model.openMicrosoftEdgeClickIts"),
      tr("pn.import.model.clickTheThreeDotsAbove"),
      tr("pn.import.model.clickExportPasswordsAgainIn"),
      tr("pn.import.model.saveTheFileAsMicrosoft"),
      tr("pn.import.model.comeBackHereAndChoose7"),
    ],
  },
  {
    id: 'brave',
    name: 'Brave',
    address: 'brave://settings/passwords',
    fileName: tr("pn.import.model.bravePasswordsCsv"),
    steps: [
      tr("pn.import.model.openBraveClickItsAddress"),
      tr("pn.import.model.nextToSavedPasswordsClick2"),
      tr("pn.import.model.clickExportPasswordsAgainIn"),
      tr("pn.import.model.saveTheFileAsBrave"),
      tr("pn.import.model.comeBackHereAndChoose7"),
    ],
  },
  {
    id: 'firefox',
    name: 'Firefox',
    address: 'about:logins',
    fileName: 'logins.csv',
    steps: [
      tr("pn.import.model.openFirefoxClickItsAddress"),
      tr("pn.import.model.clickTheThreeDotsAt"),
      tr("pn.import.model.clickExportAndConfirmWith"),
      tr("pn.import.model.saveTheFileAsLogins"),
      tr("pn.import.model.comeBackHereAndChoose7"),
    ],
  },
]

// ---------------------------------------------------------------------------------------------------------------------------------
// More browsers (kept apart from EXPORT_GUIDES, which stays Chrome, Edge, Brave and Firefox): all Chromium underneath, so the file is the same
// CSV. An address is given only where the browser's internal settings page is known (opera://, vivaldi://, arc://); for the others the steps say
// "open Settings, search for passwords, choose Export" because the page address is not verified. The file name suggested is one the main
// process recognises in Downloads (desktop/agent/vault-fill.cjs findExports); the person can still choose any .csv by hand.
// ---------------------------------------------------------------------------------------------------------------------------------
export type MoreBrowserId = 'comet' | 'dia' | 'aside' | 'opera' | 'operagx' | 'vivaldi' | 'arc' | 'browseros'

export interface MoreBrowserGuide {
  id: MoreBrowserId
  name: string
  /** Pasted into that browser's address bar. Absent when the page address is not known for sure. */
  address?: string
  steps: string[]
  fileName: string
}

const GENERIC_OPEN = (name: string) => tr("pn.import.model.openThenOpenItsSettings", { name: name })
const WINDOWS_CONFIRM = tr("pn.import.model.confirmWithYourWindowsPin")
const COME_BACK = tr("pn.import.model.comeBackHereAndChoose7")
const ADDRESS_OPEN = (name: string) => tr("pn.import.model.openClickItsAddressBar", { name: name })

export const MORE_BROWSER_GUIDES: readonly MoreBrowserGuide[] = [
  {
    id: 'comet',
    name: 'Comet',
    fileName: tr("pn.import.model.cometPasswordsCsv"),
    steps: [GENERIC_OPEN('Comet'), tr("pn.import.model.nextToTheListOf"), WINDOWS_CONFIRM, tr("pn.import.model.saveTheFileAsComet"), COME_BACK],
  },
  {
    id: 'dia',
    name: 'Dia',
    fileName: tr("pn.import.model.diaPasswordsCsv"),
    steps: [GENERIC_OPEN('Dia'), tr("pn.import.model.nextToTheListOf"), WINDOWS_CONFIRM, tr("pn.import.model.saveTheFileAsDia"), COME_BACK],
  },
  {
    id: 'aside',
    name: 'Aside',
    fileName: tr("pn.import.model.asidePasswordsCsv"),
    steps: [GENERIC_OPEN('Aside'), tr("pn.import.model.nextToTheListOf"), WINDOWS_CONFIRM, tr("pn.import.model.saveTheFileAsAside"), COME_BACK],
  },
  {
    id: 'opera',
    name: 'Opera',
    address: 'opera://settings/passwords',
    fileName: tr("pn.import.model.operaPasswordsCsv"),
    steps: [ADDRESS_OPEN('Opera'), tr("pn.import.model.nextToSavedPasswordsClick"), WINDOWS_CONFIRM, tr("pn.import.model.saveTheFileAsOpera2"), COME_BACK],
  },
  {
    id: 'operagx',
    name: tr("pn.import.model.operaGx"),
    address: 'opera://settings/passwords',
    fileName: tr("pn.import.model.operaGxPasswordsCsv"),
    steps: [ADDRESS_OPEN(tr("pn.import.model.operaGx")), tr("pn.import.model.nextToSavedPasswordsClick"), WINDOWS_CONFIRM, tr("pn.import.model.saveTheFileAsOpera"), COME_BACK],
  },
  {
    id: 'vivaldi',
    name: 'Vivaldi',
    address: 'vivaldi://settings/passwords',
    fileName: tr("pn.import.model.vivaldiPasswordsCsv"),
    steps: [ADDRESS_OPEN('Vivaldi'), tr("pn.import.model.nextToTheListOf"), WINDOWS_CONFIRM, tr("pn.import.model.saveTheFileAsVivaldi"), COME_BACK],
  },
  {
    id: 'arc',
    name: 'Arc',
    address: 'arc://settings/passwords',
    fileName: tr("pn.import.model.arcPasswordsCsv"),
    steps: [ADDRESS_OPEN('Arc'), tr("pn.import.model.nextToSavedPasswordsClick"), WINDOWS_CONFIRM, tr("pn.import.model.saveTheFileAsArc"), COME_BACK],
  },
  {
    id: 'browseros',
    name: 'BrowserOS',
    fileName: tr("pn.import.model.browserosPasswordsCsv"),
    steps: [GENERIC_OPEN('BrowserOS'), tr("pn.import.model.nextToTheListOf"), WINDOWS_CONFIRM, tr("pn.import.model.saveTheFileAsBrowseros"), COME_BACK],
  },
]

export const MORE_GUIDES_SUMMARY = tr("pn.import.model.moreBrowsersCometDiaAside")
export const moreGuideFor = (id: string): MoreBrowserGuide | undefined => MORE_BROWSER_GUIDES.find((g) => g.id === id)

export const EXPORT_LABELS_NOTE =tr("pn.import.model.menuNamesChangeBetweenVersions")

/** Shown with every guide: what happens to the file. */
export const EXPORT_SAFETY: readonly string[] = [
  tr("pn.import.model.theFileHoldsEveryPassword"),
  tr("pn.import.model.aciraReadsItOnceAnd"),
  tr("pn.import.model.whenTheImportIsDone"),
  tr("pn.import.model.cardsAreNotInThis"),
]

export const guideFor = (id: string): ExportGuide | undefined => EXPORT_GUIDES.find((g) => g.id === id)
export const managerGuideFor = (id: string): ManagerGuide | undefined => MANAGER_GUIDES.find((g) => g.id === id)

/** A password export found in Downloads: name, browser, age and size only (never a path or a row). */
export interface FoundExport {
  name: string
  browser: string
  minutesAgo: number
  kb: number
}

export function normalizeFound(raw: unknown): FoundExport[] {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { files?: unknown }).files) ? (raw as { files: unknown[] }).files : []
  return list
    .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object' && typeof (f as { name?: unknown }).name === 'string' && /\.(csv|json|1pux)$/i.test((f as { name: string }).name))
    .slice(0, 5)
    .map((f) => ({ name: String(f.name).slice(0, 120), browser: typeof f.browser === 'string' ? f.browser.slice(0, 20) : 'unknown', minutesAgo: num(f.minutesAgo), kb: num(f.kb) }))
}

export const ageText = (minutes: number): string => agoWords(minutes * 60_000)

export function foundText(files: FoundExport[]): string {
  if (files.length === 0) return tr("pn.import.model.noExportedPasswordsFileIs")
  const first = files[0]!
  const one = tr("pn.import.model.savedWhen", { name: first.name, when: ageText(first.minutesAgo) })
  return files.length === 1 ? tr("pn.import.model.foundChooseItInThe", { one: one }) : tr("pn.import.model.foundFilesTheNewestIs", { count: files.length, one: one })
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Password managers: the same CSV path (the columns are recognised by desktop/passwords/csv.cjs). Steps are the usual menu path and are
// worded loosely on purpose: every vendor renames menus. 2FA keys come across when the export has them.
// ---------------------------------------------------------------------------------------------------------------------------------
export type ManagerId = 'onepassword' | 'bitwarden' | 'proton' | 'dashlane' | 'lastpass' | 'apple' | 'nordpass' | 'keepassxc'

export interface ManagerGuide {
  id: ManagerId
  name: string
  steps: string[]
  /** Does this manager's CSV carry 2FA (authenticator) keys? Said honestly, per product. */
  twoFactor: 'yes' | 'maybe' | 'no'
}

export const MANAGER_GUIDES: readonly ManagerGuide[] = [
  { id: 'onepassword', name: '1Password', twoFactor: 'yes', steps: [tr("pn.import.model.openThe1passwordAppOn"), tr("pn.import.model.pickTheAccountOrVault"), tr("pn.import.model.confirmWithYour1passwordPassword"), tr("pn.import.model.comeBackHereAndChoose6")] },
  { id: 'bitwarden', name: 'Bitwarden', twoFactor: 'yes', steps: [tr("pn.import.model.openTheBitwardenWebVault"), tr("pn.import.model.chooseToolsThenExportVault"), tr("pn.import.model.enterYourMasterPasswordAnd"), tr("pn.import.model.comeBackHereAndChoose5")] },
  { id: 'proton', name: tr("pn.import.model.protonPass"), twoFactor: 'yes', steps: [tr("pn.import.model.openProtonPassAndChoose"), tr("pn.import.model.pickTheCsvFormatAnd2"), tr("pn.import.model.saveTheFile"), tr("pn.import.model.comeBackHereAndChoose4")] },
  { id: 'dashlane', name: 'Dashlane', twoFactor: 'maybe', steps: [tr("pn.import.model.openTheDashlaneWebApp"), tr("pn.import.model.chooseExportAsCsvAnd"), tr("pn.import.model.saveTheFile"), tr("pn.import.model.comeBackHereAndChoose3")] },
  { id: 'lastpass', name: 'LastPass', twoFactor: 'maybe', steps: [tr("pn.import.model.openTheLastpassVaultAnd"), tr("pn.import.model.confirmYourMasterPasswordSave"), tr("pn.import.model.comeBackHereAndChoose2"), tr("pn.import.model.lastpassAuthenticatorKeysAreNot")] },
  { id: 'apple', name: tr("pn.import.model.applePasswords"), twoFactor: 'yes', steps: [tr("pn.import.model.onAMacOpenThe"), tr("pn.import.model.confirmWithTouchIdOr"), tr("pn.import.model.copyTheFileToThis"), tr("pn.import.model.appleSPasswordsOnWindows")] },
  { id: 'nordpass', name: 'NordPass', twoFactor: 'no', steps: [tr("pn.import.model.openNordpassAndChooseSettings"), tr("pn.import.model.pickTheCsvFormatAnd"), tr("pn.import.model.saveTheFile"), 'Come back here and choose the file. Only the password items are imported; cards and notes are skipped. NordPass does not put 2FA keys in this file.'] },
  { id: 'keepassxc', name: 'KeePassXC', twoFactor: 'yes', steps: [tr("pn.import.model.openYourDatabaseInKeepassxc"), tr("pn.import.model.saveTheFile"), tr("pn.import.model.comeBackHereAndChoose")] },
]

/** What the file chooser takes: the browsers' and managers' CSV, Bitwarden's unencrypted JSON and 1Password's .1pux (checked by content, not only by name). */
export const FILE_TYPES_NOTE = tr("pn.import.model.theFileChooserTakesCsv")

/** One honest sentence for the first-run card and Settings: what comes over from another browser and what does not. */
export const IMPORT_COVERAGE =
  tr("pn.import.model.comesOverBookmarksHistoryAnd")
export const SESSIONS_NOTE =
  tr("pn.import.model.notImportedCookiesAndSigned")
