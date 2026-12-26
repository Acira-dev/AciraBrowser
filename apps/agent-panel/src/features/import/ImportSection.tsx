// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Import and the first-run card "Bring your browser data". Bookmarks, history and the default search engine run through the browser's
// existing importer (`import.sources`, `import.run`); a passwords CSV goes through the hardened passwords import (`import.csv` steps: preview,
// apply, trash). Cards are added in the browser's Passwords settings. Only counts are shown.
import { useCallback, useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import './import.css'
import { ImportWizard } from './ImportWizard'
import {
  applyText, browserResultText, EXPORT_GUIDES, EXPORT_LABELS_NOTE, EXPORT_SAFETY, FILE_TYPES_NOTE, FILE_WARNING, foundBrowsers, foundBrowsersText, foundText, guideFor, IMPORT_COVERAGE, MANAGER_GUIDES, managerGuideFor, MORE_BROWSER_GUIDES,
  MORE_GUIDES_SUMMARY, moreGuideFor, normalizeApply, normalizeBrowserResult, normalizeCsvPreview, normalizeFound, normalizeSources, previewText, SESSIONS_NOTE, willImport,
  type CsvApplyResult, type CsvPreview, type ExportBrowserId, type FoundExport, type ImportSource, type ManagerId, type MoreBrowserId,
} from './model'

import { tr, trRich } from '../../ui/tr'
const errorText = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback)

/** "Import from your old browser" (ImportWizard.tsx, channel `import.hub`); the one-button importer below is what an older shell gets. */
export function BrowserDataImport({ compact }: { compact?: boolean }) {
  return <ImportWizard compact={compact} fallback={<LegacyBrowserDataImport compact={compact} />} />
}

function LegacyBrowserDataImport({ compact }: { compact?: boolean }) {
  const [sources, setSources] = useState<ImportSource[] | undefined>()
  const [choice, setChoice] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | undefined>()
  const [problem, setProblem] = useState<string | undefined>()

  useEffect(() => {
    let live = true
    ipc()
      .invoke('import.sources')
      .then((raw) => {
        if (!live) return
        const list = normalizeSources(raw)
        setSources(list)
        setChoice(list[0]?.id ?? '')
      })
      .catch(() => live && setSources([]))
    return () => {
      live = false
    }
  }, [])

  const run = async () => {
    if (!choice) return
    setBusy(true)
    setProblem(undefined)
    setResult(undefined)
    try {
      setResult(browserResultText(normalizeBrowserResult(await ipc().invoke('import.run', { sourceId: choice }))))
    } catch (error) {
      setProblem(errorText(error, tr("pn.import.ImportSection.thatImportDidNotWork")))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="ap-import__block" aria-label={tr("pn.import.ImportSection.browserData")}>
      {!compact && <h3 className="ap-import__h">{tr("pn.import.ImportSection.bookmarksHistoryAndSearchEngine")}</h3>}
      {sources === undefined && <p className="ap-muted">{tr("pn.import.ImportSection.lookingForBrowsersOnThis")}</p>}
      {sources && sources.length === 0 && <p className="ap-muted">{tr("pn.import.ImportSection.noOtherBrowserProfileWas")}</p>}
      {sources && sources.length > 0 && <p className="ap-muted ap-import__small" data-testid="import-found-browsers">{foundBrowsersText(foundBrowsers(sources))}</p>}
      {sources && sources.length > 0 && (
        <div className="ap-row">
          <label className="ap-field ap-import__select">
            <span>{tr("setup.import.legend")}</span>
            <select value={choice} onChange={(e) => setChoice(e.target.value)} disabled={busy}>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={busy || !choice} onClick={() => void run()}>
            {busy ? 'Importing...' : tr("pn.import.ImportSection.importBookmarksHistoryAndSearch")}
          </button>
        </div>
      )}
      {result && <p className="ap-import__ok" role="status">{result}</p>}
      {problem && <p className="ap-import__problem" role="alert">{problem}</p>}
      <p className="ap-muted ap-import__small" data-testid="import-coverage">{IMPORT_COVERAGE}</p>
      <p className="ap-muted ap-import__small" data-testid="import-sessions-note">{SESSIONS_NOTE}</p>
    </section>
  )
}

type CsvState =
  | { phase: 'idle' }
  | { phase: 'working'; label: string }
  | { phase: 'preview'; preview: CsvPreview }
  | { phase: 'imported'; preview: CsvPreview; result: CsvApplyResult }
  | { phase: 'finished'; text: string }

/**
 * Guided export: pick the browser, see the exact steps and the page address to paste (browser-internal addresses cannot be opened by a link from
 * here), then "I saved it" looks in Downloads (names only) so the person knows which file to choose.
 */
export function ExportHelper() {
  const [browser, setBrowser] = useState<ExportBrowserId>('chrome')
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [found, setFound] = useState<FoundExport[] | undefined>()
  const [looking, setLooking] = useState(false)
  const guide = guideFor(browser) ?? EXPORT_GUIDES[0]!

  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(guide.address)
      setCopy('copied')
    } catch {
      setCopy('failed')
    }
  }

  const look = async () => {
    setLooking(true)
    try {
      setFound(normalizeFound(await ipc().invoke('import.csv', { step: 'find' })))
    } catch {
      setFound([])
    } finally {
      setLooking(false)
    }
  }

  return (
    <details className="ap-import__guide">
      <summary>{tr("pn.import.ImportSection.howToExportYourPasswords")}</summary>
      <div className="ap-import__tabs" role="tablist" aria-label={tr("shortcutGroup.browser")}>
        {EXPORT_GUIDES.map((g) => (
          <button
            key={g.id}
            type="button"
            role="tab"
            aria-selected={g.id === browser}
            aria-label={g.name}
            className={`ap-btn acira-button acira-button-secondary ap-btn--sm${g.id === browser ? ' ap-btn--primary acira-button-secondary' : ''}`}
            onClick={() => { setBrowser(g.id); setCopy('idle') }}
          >
            {g.name}
          </button>
        ))}
      </div>
      <p className="ap-import__small">
        {trRich("pn.import.ImportSection.pageToOpenIn", { name: guide.name, code: <code className="ap-import__address" data-testid="export-address">{guide.address}</code>, button: <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" onClick={() => void copyAddress()}>
          {tr("rewind.copyAddress")}
        </button>, span: copy === 'copied' && <span className="ap-import__ok" role="status"> {tr("pn.import.ImportSection.copied")}</span>, span2: copy === 'failed' && <span className="ap-muted"> {tr("pn.import.ImportSection.couldNotCopySelectThe")}</span> })}</p>
      <ol className="ap-import__steps" aria-label={tr("pn.import.ImportSection.exportFrom", { name: guide.name })}>
        {guide.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p className="ap-muted ap-import__small">{EXPORT_LABELS_NOTE}</p>
      <ul className="ap-import__safety" aria-label={tr("pn.import.ImportSection.aboutTheFile")}>
        {EXPORT_SAFETY.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <div className="ap-row">
        <button type="button" className="ap-btn acira-button acira-button-secondary" disabled={looking} onClick={() => void look()}>
          {looking ? 'Looking...' : tr("pn.import.ImportSection.iSavedTheFileLook")}
        </button>
      </div>
      {found && <p className="ap-import__small" data-testid="export-found" role="status">{foundText(found)}</p>}
    </details>
  )
}

/** Coming from a password manager (1Password, Bitwarden, Apple Passwords, ...): the same CSV path, with the manager's own export steps. */
export function ManagerExportHelper() {
  const [manager, setManager] = useState<ManagerId>('onepassword')
  const guide = managerGuideFor(manager) ?? MANAGER_GUIDES[0]!
  return (
    <details className="ap-import__guide">
      <summary>{MANAGER_SUMMARY}</summary>
      <div className="ap-import__tabs" role="tablist" aria-label={tr("pn.import.ImportSection.passwordManager")}>
        {MANAGER_GUIDES.map((g) => (
          <button key={g.id} type="button" role="tab" aria-label={g.name} aria-selected={g.id === manager} className={`ap-btn acira-button acira-button-secondary ap-btn--sm${g.id === manager ? ' ap-btn--primary acira-button-primary' : ''}`} onClick={() => setManager(g.id)}>
            {g.name}
          </button>
        ))}
      </div>
      <ol className="ap-import__steps" aria-label={tr("pn.import.ImportSection.exportFrom", { name: guide.name })}>
        {guide.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p className="ap-muted ap-import__small" data-testid="manager-2fa">
        {guide.twoFactor === 'yes' ? tr("pn.import.ImportSection.thisExportIncludesYour2fa") : guide.twoFactor === 'maybe' ? tr("pn.import.ImportSection.thisExportMayInclude2fa") : tr("pn.import.ImportSection.thisExportHasNo2fa")}
      </p>
      <p className="ap-muted ap-import__small">{EXPORT_LABELS_NOTE}</p>
    </details>
  )
}

/**
 * Guided export for the other Chromium browsers (Comet, Dia, Aside, Opera, Opera GX, Vivaldi, Arc, BrowserOS). Same CSV path as the helper
 * above; the page address is shown only where it is known, otherwise the steps say to search Settings for "passwords".
 */
export function MoreBrowsersExportHelper() {
  const [browser, setBrowser] = useState<MoreBrowserId>(MORE_BROWSER_GUIDES[0]!.id)
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [found, setFound] = useState<FoundExport[] | undefined>()
  const [looking, setLooking] = useState(false)
  const guide = moreGuideFor(browser) ?? MORE_BROWSER_GUIDES[0]!

  const copyAddress = async () => {
    if (!guide.address) return
    try {
      await navigator.clipboard.writeText(guide.address)
      setCopy('copied')
    } catch {
      setCopy('failed')
    }
  }

  const look = async () => {
    setLooking(true)
    try {
      setFound(normalizeFound(await ipc().invoke('import.csv', { step: 'find' })))
    } catch {
      setFound([])
    } finally {
      setLooking(false)
    }
  }

  return (
    <details className="ap-import__guide">
      <summary>{MORE_GUIDES_SUMMARY}</summary>
      <div className="ap-import__tabs" role="tablist" aria-label={tr("pn.import.ImportSection.moreBrowsers")}>
        {MORE_BROWSER_GUIDES.map((g) => (
          <button key={g.id} type="button" role="tab" aria-label={g.name} aria-selected={g.id === browser} className={`ap-btn acira-button acira-button-secondary ap-btn--sm${g.id === browser ? ' ap-btn--primary acira-button-primary' : ''}`} onClick={() => { setBrowser(g.id); setCopy('idle'); setFound(undefined) }}>
            {g.name}
          </button>
        ))}
      </div>
      {guide.address ? (
        <p className="ap-import__small">
          {trRich("pn.import.ImportSection.pageToOpenIn", { name: guide.name, code: <code className="ap-import__address" data-testid="more-export-address">{guide.address}</code>, button: <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" onClick={() => void copyAddress()}>
            {tr("browsermenu.copyPageAddress")}
          </button>, span: copy === 'copied' && <span className="ap-import__ok" role="status"> {tr("pn.import.ImportSection.copied")}</span>, span2: copy === 'failed' && <span className="ap-muted"> {tr("pn.import.ImportSection.couldNotCopySelectThe")}</span> })}</p>
      ) : (
        <p className="ap-muted ap-import__small" data-testid="more-export-no-address">{trRich("pn.import.ImportSection.hasNoPageAddressTo", { name: guide.name })}</p>
      )}
      <ol className="ap-import__steps" aria-label={tr("pn.import.ImportSection.exportFrom", { name: guide.name })}>
        {guide.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p className="ap-muted ap-import__small">{EXPORT_LABELS_NOTE}</p>
      <p className="ap-muted ap-import__small">{trRich("pn.import.ImportSection.aciraOffersToMoveThe", { value: EXPORT_SAFETY[0] })}</p>
      <div className="ap-row">
        <button type="button" className="ap-btn acira-button acira-button-secondary" disabled={looking} onClick={() => void look()}>
          {looking ? 'Looking...' : tr("pn.import.ImportSection.lookInDownloadsForThe")}
        </button>
      </div>
      {found && <p className="ap-import__small" data-testid="more-export-found" role="status">{foundText(found)}</p>}
    </details>
  )
}

export const MANAGER_SUMMARY = tr("pn.import.ImportSection.comingFromAPasswordManager")

export function PasswordsCsvImport({ compact }: { compact?: boolean }) {
  const [state, setState] = useState<CsvState>({ phase: 'idle' })
  const [problem, setProblem] = useState<string | undefined>()

  const step = useCallback(async (payload: { step: string; token?: string }) => ipc().invoke<Record<string, unknown>>('import.csv', payload), [])

  const choose = async () => {
    setProblem(undefined)
    setState({ phase: 'working', label: tr("pn.import.ImportSection.waitingForWindowsHello") })
    try {
      const parsed = normalizeCsvPreview(await step({ step: 'preview' }))
      if (parsed.kind === 'preview') setState({ phase: 'preview', preview: parsed.preview })
      else {
        if (parsed.kind === 'error') setProblem(parsed.message)
        setState({ phase: 'idle' })
      }
    } catch (error) {
      setProblem(errorText(error, tr("memberCard.failed")))
      setState({ phase: 'idle' })
    }
  }

  const apply = async (preview: CsvPreview) => {
    setState({ phase: 'working', label: tr("pwp.importing") })
    try {
      setState({ phase: 'imported', preview, result: normalizeApply(await step({ step: 'apply', token: preview.token }), preview) })
    } catch (error) {
      setProblem(errorText(error, tr("pn.import.ImportSection.theImportDidNotFinish")))
      setState({ phase: 'preview', preview })
    }
  }

  const finish = async (preview: CsvPreview, how: 'trash' | 'done', result?: CsvApplyResult) => {
    setProblem(undefined)
    try {
      const out = await step({ step: how, token: preview.token })
      const text = result ? applyText(result) : tr("pn.import.ImportSection.nothingWasImported")
      if (how === 'trash' && out.fileTrashed === true) setState({ phase: 'finished', text: tr("pn.import.ImportSection.theFileIsInThe", { text: text }) })
      else if (how === 'trash') {
        setProblem(tr("pn.import.ImportSection.theFileWasNotMoved"))
        await step({ step: 'done' })
        setState({ phase: 'finished', text })
      } else setState({ phase: 'finished', text })
    } catch (error) {
      setProblem(errorText(error, tr("pn.agents.model.thatDidNotWork")))
    }
  }

  return (
    <section className="ap-import__block" aria-label={tr("pw.dialog.filterFile")}>
      {!compact && <h3 className="ap-import__h">{tr("pn.import.ImportSection.passwordsCsvFile")}</h3>}
      {state.phase === 'idle' && (
        <>
          <ExportHelper />
          <MoreBrowsersExportHelper />
          <ManagerExportHelper />
          <p className="ap-muted ap-import__small" data-testid="import-file-types">{FILE_TYPES_NOTE}</p>
          <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => void choose()}>
            {tr("pn.import.ImportSection.choosePasswordsFile")}
          </button>
        </>
      )}
      {state.phase === 'working' && <p className="ap-muted">{state.label}</p>}
      {state.phase === 'preview' && (
        <>
          <p data-testid="csv-preview">{previewText(state.preview)}</p>
          <div className="ap-row">
            <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={willImport(state.preview) === 0} onClick={() => void apply(state.preview)}>
              {willImport(state.preview) === 0 ? tr("pn.import.ImportSection.nothingNewToImport") : tr("pn.import.ImportSection.importPreviewPluralOnePassword", { preview: willImport(state.preview) })}
            </button>
            <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => void finish(state.preview, 'done')}>
              {tr("dialog.cancel")}
            </button>
          </div>
        </>
      )}
      {state.phase === 'imported' && (
        <>
          <p className="ap-import__ok" role="status">{applyText(state.result)}</p>
          <p className="ap-muted ap-import__small">{FILE_WARNING}</p>
          <div className="ap-row">
            <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" onClick={() => void finish(state.preview, 'trash', state.result)}>
              {tr("pn.import.ImportSection.moveTheFileToThe")}
            </button>
            <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => void finish(state.preview, 'done', state.result)}>
              {tr("pn.import.ImportSection.keepTheFile")}
            </button>
          </div>
        </>
      )}
      {state.phase === 'finished' && (
        <>
          <p className="ap-import__ok" role="status">{state.text}</p>
          <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" onClick={() => setState({ phase: 'idle' })}>
            {tr("pn.import.ImportSection.importAnotherFile")}
          </button>
        </>
      )}
      {problem && <p className="ap-import__problem" role="alert">{problem}</p>}
    </section>
  )
}

function CardsNote() {
  return (
    <section className="ap-import__block" aria-label={tr("pn.import.ImportSection.cards")}>
      <h3 className="ap-import__h">{tr("pn.import.ImportSection.cards")}</h3>
      <p className="ap-muted ap-import__small">{tr("pn.import.ImportSection.cardsAreAddedByHand")}</p>
      <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => void ipc().invoke('open-link', { url: 'acira://passwords/cards' }).catch(() => undefined)}>
        {tr("pn.import.ImportSection.addACard")}
      </button>
    </section>
  )
}

export function ImportSection() {
  return (
    <div className="ap-import">
      <BrowserDataImport />
      <PasswordsCsvImport />
      <CardsNote />
    </div>
  )
}

const DISMISS_KEY = 'acira.firstRun.import.dismissed'
function dismissed(): boolean {
  try {
    return localStorage.getItem(DISMISS_KEY) === '1'
  } catch {
    return false
  }
}

/** First-run card under the model setup: "Bring your browser data" (Chrome, Edge, Brave, Arc, Vivaldi, Opera, Comet, Dia, ...). */
export function FirstRunImport() {
  const [hidden, setHidden] = useState(dismissed)
  if (hidden) return null
  const hide = () => {
    try {
      localStorage.setItem(DISMISS_KEY, '1')
    } catch {
      /* remembered for this session only */
    }
    setHidden(true)
  }
  return (
    <section className="ap-card ap-import__first" aria-label={tr("pn.import.ImportSection.bringYourBrowserData")}>
      <div className="ap-card__head">
        <h3>{tr("pn.import.ImportSection.bringYourBrowserData")}</h3>
        <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" onClick={hide}>
          {tr("rating.notNow")}
        </button>
      </div>
      <p className="ap-muted ap-import__small">{tr("pn.import.ImportSection.bookmarksHistoryAndYourSearch")}</p>
      <BrowserDataImport compact />
      <PasswordsCsvImport compact />
    </section>
  )
}
