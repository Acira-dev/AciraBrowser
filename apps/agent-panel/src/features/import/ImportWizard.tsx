// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Import and the first-run card: "Import from your old browser". Pick the browsers and profiles found on this PC, pick what to bring (bookmarks, history,
// search engines, saved passwords, signed-in sessions, open tabs and groups, extensions), see an exact preview with honest "cannot read" counts, import into the current
// profile or a matching one, and undo any import. Safari's export ZIP and Claude Code / Codex chat history are here too. Self-contained: it talks only to `import.hub`
// and renders `fallback` (the older single-button importer) when the shell does not answer it.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ipc } from '../../ipc/client'
import { closeSettings, newChatId, openChat } from '../../state/app'
import './import.css'
import './wizard.css'
import {
  CATEGORY_INFO, CATEGORY_LABEL, DEFAULT_CATEGORIES, HUB_COVERAGE_COMES, HUB_COVERAGE_NOT, HUB_COVERAGE_WINDOWS, normalizePreview, normalizeRun, normalizeScan, PASSWORD_FILE_NOTE, previewLine, resultLine, signMeInMessage,
  type HubBatch, type HubBrowser, type HubCategory, type HubExtension, type HubPreview, type HubRun, type HubScan, type SignInSite,
} from './wizard-model'

import { tr, trRich, currentLocale } from '../../ui/tr'
const errorText = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback)
const hub = <T = unknown,>(payload: Record<string, unknown>) => ipc().invoke<T>('import.hub', payload)

/** The app-bound-encryption note is about Chrome on Windows: a Mac or Linux says nothing about it. */
const onWindows = (): boolean => !/mac|linux|iphone|ipad/i.test(typeof navigator === 'undefined' ? '' : navigator.platform || '')
type Target = 'active' | 'matching' | `profile:${string}`

export function ImportWizard({ compact, fallback }: { compact?: boolean; fallback: ReactNode }) {
  const [scan, setScan] = useState<HubScan | undefined | 'none'>(undefined)
  useEffect(() => {
    let live = true
    hub({ action: 'scan' })
      .then((raw) => live && setScan(normalizeScan(raw) ?? 'none'))
      .catch(() => live && setScan('none'))
    return () => {
      live = false
    }
  }, [])
  if (scan === undefined || scan === 'none') return <>{fallback}</>
  return <Wizard scan={scan} compact={compact} />
}

function Wizard({ scan, compact }: { scan: HubScan; compact?: boolean }) {
  const all = useMemo(() => scan.browsers.flatMap((b) => b.sources.map((s) => ({ ...s, browser: b.browser }))), [scan])
  const [picked, setPicked] = useState<Set<string>>(() => new Set(scan.browsers[0]?.sources.map((s) => s.id) ?? []))
  const [cats, setCats] = useState<Set<HubCategory>>(() => new Set(DEFAULT_CATEGORIES))
  const [target, setTarget] = useState<Target>('active')
  const [busy, setBusy] = useState<'' | 'preview' | 'import'>('')
  const [previews, setPreviews] = useState<HubPreview[] | undefined>()
  const [run, setRun] = useState<HubRun | undefined>()
  const [problem, setProblem] = useState<string | undefined>()
  const [undone, setUndone] = useState<Record<string, string>>({})

  const chosen = all.filter((s) => picked.has(s.id))
  const offered = (c: HubCategory) => chosen.some((s) => s.offers[c])
  const toggleSource = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const toggleCat = (c: HubCategory) => setCats((p) => { const n = new Set(p); if (n.has(c)) n.delete(c); else n.add(c); return n })
  const toggleBrowser = (b: HubBrowser) => setPicked((p) => { const n = new Set(p); const every = b.sources.every((s) => n.has(s.id)); for (const s of b.sources) { if (every) n.delete(s.id); else n.add(s.id) } return n })
  const activeCats = [...cats].filter(offered)
  const targetPayload = target === 'active' ? { mode: 'active' } : target === 'matching' ? { mode: 'matching' } : { mode: 'profile', profileId: target.slice(8) }

  const doPreview = async () => {
    setBusy('preview'); setProblem(undefined); setRun(undefined); setPreviews(undefined)
    try {
      const out: HubPreview[] = []
      for (const s of chosen) {
        const p = normalizePreview(await hub({ action: 'preview', sourceId: s.id }))
        if (p) out.push(p)
      }
      setPreviews(out)
    } catch (error) {
      setProblem(errorText(error, tr("pn.import.ImportWizard.couldNotLookInsideThat")))
    } finally { setBusy('') }
  }
  const doRun = async () => {
    setBusy('import'); setProblem(undefined); setPreviews(undefined); setUndone({})
    try {
      const result = normalizeRun(await hub({ action: 'run', sourceIds: chosen.map((s) => s.id), categories: activeCats, target: targetPayload }))
      if (!result) throw new Error(tr("pn.import.ImportWizard.theBrowserDidNotAnswer"))
      setRun(result)
    } catch (error) {
      setProblem(errorText(error, tr("pn.import.ImportSection.thatImportDidNotWork")))
    } finally { setBusy('') }
  }
  const doUndo = async (batch: HubBatch) => {
    if (!batch.batchId) return
    setProblem(undefined)
    try {
      const r = (await hub<{ undone?: boolean; cookiesRemoved?: number; passwordsRemoved?: number }>({ action: 'undo', batchId: batch.batchId })) ?? {}
      const bits = ['Undone.']
      if (r.cookiesRemoved) bits.push(`${r.cookiesRemoved} cookies removed.`)
      if (r.passwordsRemoved) bits.push(`${r.passwordsRemoved} passwords removed from your vault.`)
      setUndone((u) => ({ ...u, [batch.batchId as string]: bits.join(' ') }))
    } catch (error) { setProblem(errorText(error, tr("pn.import.ImportWizard.thatImportCouldNotBe"))) }
  }

  if (!all.length) {
    return (
      <section className="ap-import__block ap-wiz" aria-label={tr("pn.import.ImportWizard.importFromYourOldBrowser")} data-testid="wizard">
        {!compact && <h3 className="ap-import__h">{tr("pn.import.ImportWizard.importFromYourOldBrowser")}</h3>}
        <p className="ap-muted" data-testid="wizard-empty">{tr("pn.import.ImportWizard.noOtherBrowserProfileNoFile")}</p>
        <Coverage />
        {scan.notes.map((n) => <p key={n} className="ap-muted ap-import__small">{n}</p>)}
        <MoreSources compact={compact} scan={scan} />
      </section>
    )
  }

  return (
    <section className="ap-import__block ap-wiz" aria-label={tr("pn.import.ImportWizard.importFromYourOldBrowser")} data-testid="wizard">
      {!compact && <h3 className="ap-import__h">{tr("pn.import.ImportWizard.importFromYourOldBrowser")}</h3>}
      <p className="ap-muted ap-import__small">{tr("pn.import.ImportWizard.nothingIsReadUntilYou")}</p>
      <Coverage />
      <fieldset className="ap-wiz__group">
        <legend>{tr("setup.import.found")}</legend>
        {scan.browsers.map((b) => (
          <div key={b.browser} className="ap-wiz__browser" data-testid={`browser-${b.browser}`}>
            <label className="ap-check ap-wiz__bname">
              <input type="checkbox" checked={b.sources.every((s) => picked.has(s.id))} onChange={() => toggleBrowser(b)} disabled={busy !== ''} aria-label={tr("pn.import.ImportWizard.allProfiles", { browser: b.browser })} />
              <span className="ap-wiz__bhead"><strong>{b.browser}</strong> <span className="ap-muted">{tr("setup.count.profiles", { count: b.sources.length })}</span></span>
            </label>
            <div className="ap-wiz__profiles">
              {b.sources.map((s) => (
                <label key={s.id} className="ap-check">
                  <input type="checkbox" checked={picked.has(s.id)} onChange={() => toggleSource(s.id)} disabled={busy !== ''} aria-label={`${b.browser} ${s.name}`} />
                  {s.picture ? <Avatar src={s.picture} /> : null}
                  <span>{s.name}</span>
                  {s.email ? <span className="ap-muted"> {s.email}</span> : null}
                </label>
              ))}
            </div>
          </div>
        ))}
      </fieldset>

      <fieldset className="ap-wiz__group">
        <legend>{tr("pn.import.ImportWizard.whatToBring")}</legend>
        {CATEGORY_INFO.map((c) => {
          const can = offered(c.id)
          return (
            <label key={c.id} className="ap-check ap-wiz__cat" data-disabled={!can}>
              <input type="checkbox" checked={cats.has(c.id) && can} disabled={!can || busy !== ''} onChange={() => toggleCat(c.id)} aria-label={c.label} />
              <span><strong>{c.label}</strong>{can ? null : <span className="ap-muted"> {tr("pn.import.ImportWizard.notFoundInTheChosen")}</span>}<span className="ap-muted ap-import__small ap-wiz__hint">{c.hint}</span></span>
            </label>
          )
        })}
      </fieldset>

      <div className="ap-row">
        <label className="ap-field ap-import__select">
          <span>{tr("pn.import.ImportWizard.importInto")}</span>
          <select value={target} onChange={(e) => setTarget(e.target.value as Target)} disabled={busy !== ''} aria-label={tr("pn.import.ImportWizard.importInto")}>
            <option value="active">{tr("pn.import.ImportWizard.myCurrentProfile")}</option>
            <option value="matching">{tr("pn.import.ImportWizard.aMatchingProfileForEach")}</option>
            {scan.profiles.map((p) => <option key={p.id} value={`profile:${p.id}`}>{p.name}</option>)}
          </select>
        </label>
        <button type="button" className="ap-btn acira-button acira-button-secondary" disabled={busy !== '' || !chosen.length || !activeCats.length} onClick={() => void doPreview()}>{busy === 'preview' ? 'Looking...' : tr("menucustomizer.preview")}</button>
        <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={busy !== '' || !chosen.length || !activeCats.length} onClick={() => void doRun()}>{busy === 'import' ? 'Importing...' : tr("setup.import")}</button>
      </div>
      {busy === 'import' && activeCats.includes('passwords') && <p className="ap-muted ap-import__small" role="status">{tr("pn.import.ImportWizard.ifWindowsHelloAsksIt")}</p>}
      {problem && <p className="ap-import__problem" role="alert">{problem}</p>}

      {previews && (
        <div className="ap-wiz__preview" data-testid="preview">
          <h4 className="ap-import__h">{tr("pn.import.ImportWizard.whatWouldComeOver")}</h4>
          {previews.map((p) => (
            <div key={p.source.id} className="ap-wiz__card">
              <strong>{p.source.browser} {p.source.name}</strong>
              <ul>
                {activeCats.map((c) => <li key={c}><span>{CATEGORY_LABEL[c]}:</span> {previewLine(c, p.categories[c])}</li>)}
              </ul>
              {Object.entries(p.categories).filter(([k, v]) => ['passwords', 'cookies'].includes(k) && v?.note && cats.has(k as HubCategory)).map(([k, v]) => <p key={k} className="ap-muted ap-import__small">{v?.note}</p>)}
              {p.warnings.map((w) => <p key={w} className="ap-import__problem">{w}</p>)}
            </div>
          ))}
        </div>
      )}

      {run && (
        <div className="ap-wiz__results" data-testid="results" role="status">
          <h4 className="ap-import__h">{tr("setup.done")}</h4>
          {run.batches.map((b, i) => (
            <div key={b.batchId ?? `e${i}`} className="ap-wiz__card">
              <strong>{b.browser} {b.name}{b.profileName ? ` → ${b.profileName}` : ''}</strong>
              {b.error ? <p className="ap-import__problem">{b.error}</p> : (
                <ul>{b.results.filter((r) => r.category !== 'extensions').map((r) => <li key={r.category} data-status={r.status}><span>{CATEGORY_LABEL[r.category] ?? r.category}:</span> {resultLine(r)}</li>)}</ul>
              )}
              {b.results.filter((r) => r.category === 'extensions' && r.items.length).map((r) => <ExtensionList key="ext" items={r.items} note={r.message} />)}
              {b.batchId && (undone[b.batchId]
                ? <p className="ap-import__ok">{undone[b.batchId]}</p>
                : <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" onClick={() => void doUndo(b)}>{tr("import.undoThis")}</button>)}
            </div>
          ))}
          {run.batches.some((b) => b.results.some((r) => r.category === 'passwords' && r.appBound > 0)) && <p className="ap-muted ap-import__small">{PASSWORD_FILE_NOTE}</p>}
          <SignMeIn sites={signInSitesOf(run)} />
        </div>
      )}
      {scan.notes.map((n) => <p key={n} className="ap-muted ap-import__small">{n}</p>)}
      <MoreSources compact={compact} scan={scan} />
    </section>
  )
}

/** A browser profile's picture: only an inline PNG the scan already vetted (wizard-model.ts), never a remote address. */
function Avatar({ src }: { src: string }) {
  if (!src.startsWith('data:image/png;base64,')) return null
  return <img className="ap-wiz__avatar" src={src} alt="" />
}

/** The sites of every imported batch, one row per site (the most visited first). */
function signInSitesOf(run: HubRun): SignInSite[] {
  const seen = new Set<string>()
  return run.batches
    .flatMap((b) => b.signInSites ?? [])
    .sort((a, b) => b.visits - a.visits)
    .filter((s) => (seen.has(s.host) ? false : (seen.add(s.host), true)))
    .slice(0, 8)
}

/**
 * IMP-1 "Sign me in": after an import the person is signed out of most sites (another browser's sessions cannot always be carried over). One button asks
 * the agent to open each sign-in page in turn and hand over for the person to sign in, or use their saved login with Windows Hello. It sends ONE fixed message
 * in the person's own name; the existing hand-off, vault and approval rules apply to every step, and the agent never types a password it does not have.
 */
function SignMeIn({ sites }: { sites: SignInSite[] }) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(sites.map((s) => s.host)))
  const [state, setState] = useState<'idle' | 'sending' | 'failed'>('idle')
  if (!sites.length) return null
  const chosen = sites.filter((s) => picked.has(s.host))
  const toggle = (host: string) => setPicked((p) => { const n = new Set(p); if (n.has(host)) n.delete(host); else n.add(host); return n })
  const start = async () => {
    setState('sending')
    try {
      const chatId = newChatId()
      await ipc().invoke('send', { chatId, text: signMeInMessage(chosen) })
      closeSettings()
      openChat(chatId)
    } catch { setState('failed') }
  }
  return (
    <div className="ap-wiz__card" data-testid="sign-me-in">
      <strong>{tr("pn.import.ImportWizard.signMeIn")}</strong>
      <p className="ap-muted ap-import__small">{tr("pn.import.ImportWizard.youAreProbablySignedOut")}</p>
      <ul>
        {sites.map((s) => (
          <li key={s.host}>
            <label className="ap-check">
              <input type="checkbox" checked={picked.has(s.host)} disabled={state === 'sending'} onChange={() => toggle(s.host)} aria-label={tr("websiteauthcard.title", { host: s.host })} />
              <span>{s.host}</span>
              <span className="ap-muted"> {s.why === 'saved_login' ? tr("pn.import.ImportWizard.youHaveASavedLogin") : s.why === 'login_page' ? tr("pn.import.ImportWizard.youSignedInHereBefore") : tr("pn.import.ImportWizard.usuallyNeedsASignIn")}</span>
            </label>
          </li>
        ))}
      </ul>
      {state === 'failed' && <p className="ap-import__problem" role="alert">{tr("pn.import.ImportWizard.couldNotStartCheckThat")}</p>}
      <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm ap-btn--primary" disabled={state === 'sending' || !chosen.length} onClick={() => void start()}>{state === 'sending' ? 'Starting...' : tr("pn.import.ImportWizard.signInToTheseNow", { count: chosen.length })}</button>
    </div>
  )
}

function Coverage() {
  return (
    <div data-testid="wizard-coverage">
      <p className="ap-muted ap-import__small">{HUB_COVERAGE_COMES}</p>
      <p className="ap-muted ap-import__small">{HUB_COVERAGE_NOT}{onWindows() ? ` ${HUB_COVERAGE_WINDOWS}` : ''}</p>
    </div>
  )
}

function ExtensionList({ items, note }: { items: HubExtension[]; note: string }) {
  const [state, setState] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const installable = items.filter((e) => e.installable)
  const [pick, setPick] = useState<Set<string>>(() => new Set(installable.map((e) => e.id)))
  const install = async () => {
    setBusy(true)
    try {
      const out = await hub<{ results?: Array<{ id: string; status: string; error?: string }> }>({ action: 'extensions.install', ids: [...pick] })
      setState(Object.fromEntries((out?.results ?? []).map((r) => [r.id, r.status])))
    } catch (error) {
      setState(Object.fromEntries([...pick].map((id) => [id, errorText(error, 'failed')])))
    } finally { setBusy(false) }
  }
  return (
    <div className="ap-wiz__ext" data-testid="extensions">
      <p className="ap-muted ap-import__small">{note}</p>
      <ul>
        {items.map((e) => (
          <li key={e.id}>
            {e.installable ? (
              <label className="ap-check">
                <input type="checkbox" checked={pick.has(e.id)} disabled={busy} onChange={() => setPick((p) => { const n = new Set(p); if (n.has(e.id)) n.delete(e.id); else n.add(e.id); return n })} aria-label={tr("pn.import.ImportWizard.install", { name: e.name })} />
                <span>{e.name}</span>
              </label>
            ) : (
              <span>{e.name} <span className="ap-muted">{trRich("pn.import.ImportWizard.notOnTheChromeWeb", { a: e.storeUrl ? <>, <a href={e.storeUrl} target="_blank" rel="noreferrer">{tr("pn.import.ImportWizard.itsPage")}</a></> : '' })}</span></span>
            )}
            {state[e.id] ? <span className="ap-muted"> {state[e.id] === 'installed' ? tr("webApps.installed") : state[e.id] === 'cancelled' ? tr("signin.skipped") : state[e.id]}</span> : null}
          </li>
        ))}
      </ul>
      {installable.length > 0 && <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" disabled={busy || !pick.size} onClick={() => void install()}>{busy ? 'Installing...' : tr("pn.import.ImportWizard.installSelected", { size: pick.size })}</button>}
    </div>
  )
}

interface SafariPick { token: string; name: string; categories: Record<string, { count?: number; file?: boolean }>; note: string }
interface AiPreview { [source: string]: unknown }

function MoreSources({ compact, scan }: { compact?: boolean; scan: HubScan }) {
  return (
    <div className="ap-wiz__more">
      <details className="ap-import__guide" open={!compact}>
        <summary>{tr("pn.import.ImportWizard.safariExportFile")}</summary>
        <SafariImport />
      </details>
      <details className="ap-import__guide">
        <summary>{trRich("pn.import.ImportWizard.claudeCodeAndCodexChats", { PC: scan.ai.claudeCode || scan.ai.codex ? tr("pn.import.ImportWizard.foundOnThisPc") : '' })}</summary>
        <AiHistoryImport />
      </details>
      <RecentImports />
    </div>
  )
}

function SafariImport() {
  const [pick, setPick] = useState<SafariPick | undefined>()
  const [cats, setCats] = useState<Set<string>>(new Set(['bookmarks', 'history', 'passwords']))
  const [out, setOut] = useState<HubRun | undefined>()
  const [problem, setProblem] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [trashed, setTrashed] = useState(false)
  const choose = async () => {
    setBusy(true); setProblem(undefined); setOut(undefined); setTrashed(false)
    try {
      const raw = (await hub<Record<string, unknown>>({ action: 'safari.pick' })) ?? {}
      if (raw.cancelled) return
      if (typeof raw.unreadable === 'string') { setProblem(raw.unreadable); return }
      if (typeof raw.token !== 'string') throw new Error(tr("pn.import.ImportWizard.thatFileCouldNotBe"))
      setPick(raw as unknown as SafariPick)
    } catch (error) { setProblem(errorText(error, tr("pn.import.ImportWizard.thatFileCouldNotBe"))) } finally { setBusy(false) }
  }
  const go = async () => {
    if (!pick) return
    setBusy(true); setProblem(undefined)
    try {
      const result = normalizeRun(await hub({ action: 'safari.run', token: pick.token, categories: [...cats], target: { mode: 'active' } }))
      if (!result) throw new Error(tr("pn.import.ImportWizard.theBrowserDidNotAnswer"))
      setOut(result)
    } catch (error) { setProblem(errorText(error, tr("pn.import.ImportWizard.theImportDidNotWork"))) } finally { setBusy(false) }
  }
  const trash = async () => {
    if (!pick) return
    try { const r = await hub<{ fileTrashed?: boolean }>({ action: 'safari.trash', token: pick.token }); setTrashed(r?.fileTrashed === true) } catch (error) { setProblem(errorText(error, tr("pn.import.ImportWizard.theFileCouldNotBe"))) }
  }
  const undo = async (id: string | null) => { if (!id) return; try { await hub({ action: 'undo', batchId: id }); setOut(undefined); setPick(undefined) } catch (error) { setProblem(errorText(error, tr("pn.import.ImportWizard.couldNotUndo"))) } }
  const row = (id: string, label: string, n: string) => (
    <label className="ap-check" key={id}>
      <input type="checkbox" checked={cats.has(id)} onChange={() => setCats((p) => { const x = new Set(p); if (x.has(id)) x.delete(id); else x.add(id); return x })} aria-label={tr("pn.import.ImportWizard.safariExport", { value: label.split(' (')[0] })} disabled={busy} />
      <span>{label} <span className="ap-muted">{n}</span></span>
    </label>
  )
  return (
    <div className="ap-wiz__safari">
      <p className="ap-muted ap-import__small">{tr("pn.import.ImportWizard.inSafariOnYourMac")}</p>
      <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" disabled={busy} onClick={() => void choose()}>{tr("pn.import.ImportWizard.chooseTheSafariExport")}</button>
      {pick && (
        <div className="ap-wiz__card">
          <strong>{pick.name}</strong>
          {row('bookmarks', 'Bookmarks', `${pick.categories.bookmarks?.count ?? 0}`)}
          {row('history', 'History', `${pick.categories.history?.count ?? 0} pages`)}
          {pick.categories.passwords?.file ? row('passwords', tr("pn.import.ImportWizard.passwordsFileSavedToYour"), '') : null}
          <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--primary ap-btn--sm" disabled={busy || !cats.size} onClick={() => void go()}>{tr("setup.import")}</button>
        </div>
      )}
      {out && (
        <div className="ap-wiz__results" role="status">
          {out.batches.map((b, i) => (
            <div key={i} className="ap-wiz__card">
              <ul>{b.results.map((r) => <li key={r.category}><span>{CATEGORY_LABEL[r.category] ?? r.category}:</span> {resultLine(r)}</li>)}</ul>
              {b.batchId && <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" onClick={() => void undo(b.batchId)}>{tr("import.undoThis")}</button>}
            </div>
          ))}
          {out.canTrash && !trashed && <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" onClick={() => void trash()}>{tr("pn.import.ImportWizard.moveTheExportFileTo")}</button>}
          {trashed && <p className="ap-import__ok">{tr("pn.import.ImportWizard.theExportFileIsIn")}</p>}
        </div>
      )}
      {problem && <p className="ap-import__problem" role="alert">{problem}</p>}
    </div>
  )
}

interface AiSource { sessions: Array<{ messages?: number }>; found?: boolean; skipped?: number }
const AI_LABEL: Record<string, string> = { 'claude-code': tr("pn.model.CodingAgents.claudeCode"), codex: 'Codex' }

function AiHistoryImport() {
  const [preview, setPreview] = useState<Record<string, AiSource> | undefined>()
  const [sources, setSources] = useState<Set<string>>(new Set(['claude-code', 'codex']))
  const [done, setDone] = useState<{ batchId?: string; created: number; duplicates: number; failed: number } | undefined>()
  const [undone, setUndone] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const look = async () => {
    setBusy(true); setProblem(undefined); setDone(undefined); setUndone(false)
    try {
      const raw = (await hub<Record<string, unknown>>({ action: 'ai.preview' })) ?? {}
      const out: Record<string, AiSource> = {}
      for (const key of ['claude-code', 'codex']) { const v = raw[key] as AiSource | undefined; if (v && Array.isArray(v.sessions)) out[key] = v }
      setPreview(out)
    } catch (error) { setProblem(errorText(error, tr("pn.import.ImportWizard.couldNotLookForChats"))) } finally { setBusy(false) }
  }
  const go = async () => {
    setBusy(true); setProblem(undefined)
    try {
      const r = (await hub<{ batchId?: string; created?: number; duplicates?: number; failed?: number }>({ action: 'ai.run', sources: [...sources] })) ?? {}
      setDone({ batchId: r.batchId, created: r.created ?? 0, duplicates: r.duplicates ?? 0, failed: r.failed ?? 0 })
    } catch (error) { setProblem(errorText(error, tr("pn.import.ImportWizard.theChatsCouldNotBe"))) } finally { setBusy(false) }
  }
  const undo = async () => { if (!done?.batchId) return; try { await hub({ action: 'ai.undo', batchId: done.batchId }); setUndone(true) } catch (error) { setProblem(errorText(error, tr("pn.import.ImportWizard.couldNotUndo"))) } }
  const total = preview ? [...sources].reduce((n, k) => n + (preview[k]?.sessions.length ?? 0), 0) : 0
  return (
    <div className="ap-wiz__ai">
      <p className="ap-muted ap-import__small">{tr("pn.import.ImportWizard.pastChatsBecomeReadOnly")}</p>
      <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" disabled={busy} onClick={() => void look()}>{tr("pn.import.ImportWizard.lookForChats")}</button>
      {preview && (
        <div className="ap-wiz__card">
          {Object.keys(preview).length === 0 && <p className="ap-muted">{tr("pn.import.ImportWizard.noClaudeCodeOrCodex")}</p>}
          {Object.entries(preview).map(([key, v]) => (
            <label className="ap-check" key={key}>
              <input type="checkbox" checked={sources.has(key)} onChange={() => setSources((p) => { const n = new Set(p); if (n.has(key)) n.delete(key); else n.add(key); return n })} aria-label={AI_LABEL[key]} disabled={busy} />
              <span>{AI_LABEL[key]} <span className="ap-muted">{v.sessions.length} chats</span></span>
            </label>
          ))}
          {total > 0 && <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--primary ap-btn--sm" disabled={busy} onClick={() => void go()}>{trRich("pn.import.ImportWizard.importChats", { total: total })}</button>}
        </div>
      )}
      {done && (
        <div className="ap-wiz__results" role="status">
          <p className="ap-import__ok">{trRich("pn.import.ImportWizard.chatsImported", { created: done.created, here: done.duplicates ? tr("pn.import.ImportWizard.wereAlreadyHere", { duplicates: done.duplicates }) : '', read: done.failed ? tr("pn.import.ImportWizard.couldNotBeRead", { failed: done.failed }) : '' })}</p>
          {done.batchId && !undone && done.created > 0 && <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" onClick={() => void undo()}>{tr("import.undoThis")}</button>}
          {undone && <p className="ap-import__ok">{tr("pn.import.ImportWizard.removed")}</p>}
        </div>
      )}
      {problem && <p className="ap-import__problem" role="alert">{problem}</p>}
    </div>
  )
}

interface PastBatch { id: string; browser: string; name: string; createdAt: number; undone: boolean }

function RecentImports() {
  const [batches, setBatches] = useState<PastBatch[] | undefined>()
  const [problem, setProblem] = useState<string | undefined>()
  const load = useCallback(async () => {
    try {
      const raw = await hub<{ batches?: unknown }>({ action: 'batches' })
      const list = Array.isArray(raw?.batches) ? (raw.batches as PastBatch[]) : []
      setBatches(list.filter((b) => b && typeof b.id === 'string' && !b.undone).sort((a, b) => b.createdAt - a.createdAt).slice(0, 8))
    } catch { setBatches([]) }
  }, [])
  return (
    <details className="ap-import__guide" onToggle={(e) => { if ((e.target as HTMLDetailsElement).open && batches === undefined) void load() }}>
      <summary>{tr("pn.import.ImportWizard.earlierImports")}</summary>
      {batches === undefined && <p className="ap-muted ap-import__small">{tr("pn.chats.ScheduledList.loading")}</p>}
      {batches && batches.length === 0 && <p className="ap-muted ap-import__small">{tr("pn.import.ImportWizard.noImportsToUndo")}</p>}
      {batches && batches.map((b) => (
        <div key={b.id} className="ap-row">
          <span>{b.browser} {b.name} <span className="ap-muted">{new Date(b.createdAt).toLocaleDateString(currentLocale())}</span></span>
          <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" onClick={() => void hub({ action: 'undo', batchId: b.id }).then(load).catch((error) => setProblem(errorText(error, tr("pn.import.ImportWizard.couldNotUndo"))))}>{tr("toast.undo")}</button>
        </div>
      ))}
      {problem && <p className="ap-import__problem" role="alert">{problem}</p>}
    </details>
  )
}
