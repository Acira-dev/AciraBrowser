// SPDX-License-Identifier: AGPL-3.0-only
// Settings › Acira (96 §4.9, 98 D13): the ONE settings destination is the browser's own Settings. The browser draws its nav (the
// Acira group), the page title and its lede; this view, placed by the browser over the rest of the page, draws only the rows
// (`@browser/features/settings/settings.css`, scoped by the `browser-settings settings-acira` classes, styles fields, switches and
// disclosures exactly as in the browser). There is no settings sheet of the panel's own any more: every "Settings ›" link in the chat
// asks the shell to open the browser's Settings at a page (`openSettings`, see pages.ts for section -> page).
import { useGateFeed, useGatePhase, useSignInFirst } from '../features/account/gate'
import { GateWait, SignInFirst } from '../features/account/TaskGateCards'
import { useEffect, useRef, useState, useLayoutEffect } from 'react'
import '@browser/features/settings/settings.css'
import './settings.css'
import { followAnchor } from './revealAnchor'
import { CANONICAL_SECTIONS, getRegistry } from '../app/registry'
import { useApp } from '../state/app'
import { ipc } from '../ipc/client'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { pageForSection } from './pages'
import { SettingsPageWordsContext } from './pageWords'

import { tr } from '../ui/tr'
const titleOf = (s: { id: string; title?: string }) => s.title || CANONICAL_SECTIONS.find(c => c.id === s.id)?.title || s.id

/**
 * The pages of Settings › Acira. A page can hold several of the panel's sections: the first one is the page itself, the others follow as
 * the browser's groups (a 16/24 heading, then their rows). Keys are the nav ids the browser sends (`aciraSettingsPages` in
 * src/features/settings/AciraAgentSettings.tsx: every key here is a page there, and settings/pages.ts agrees).
 */
export const BROWSER_PAGES: Record<string, string[]> = {
  behaviour: ['behaviour'],
  model: ['model', 'agents', 'plan'],
  plans: ['plans'],
  rules: ['rules'],
  activity: ['activity'],
  auditlog: ['auditlog'],
  backtest: ['backtest'],
  accounts: ['accounts'],
  vault: ['vault'],
  connectors: ['connectors', 'websearch', 'integrations'],
  schedules: ['schedules'],
  skills: ['skills'],
  memory: ['memory'],
  phone: ['phone'],
  privacy: ['privacy', 'leaves', 'enterprise', 'files'],
  import: ['import'],
  help: ['quick-ask', 'help', 'safety', 'about'],
}

/** 99 SET-2 / SETP-4: what main hands over with the slot: the page's title and lede (the chrome translated them, so the page reads in the browser's language) and the row a Settings search result named. Empty on an older shell.
 *  A3-34: main sends them in the SAME message that opens the page (`seed`, the store's `surfaceWords`), so the first picture has the right title and nothing waits; what is read or pushed afterwards
 *  (a language change, a search result on the open page) carries the page it is for and replaces the seed only for that page, and only if it came after the message that opened it. */
interface PageWords { title: string; lede: string; anchor: string }
type Told = PageWords & { page: string; seed: unknown }
const text = (v: unknown): string => (typeof v === 'string' ? v : '')
const NO_WORDS: PageWords = { title: '', lede: '', anchor: '' }
/** The page a slot's section belongs to, the way the sheet names its own page. */
const pageOf = (section: unknown): string => { const id = text(section); return id ? (pageForSection(id) ?? id) : '' }
function usePageWords(nav: string | undefined, seed: { section: string; title: string; lede: string; anchor: string } | undefined): PageWords {
  const [told, setTold] = useState<Told>({ ...NO_WORDS, page: '', seed: undefined })
  const seedNow = useRef(seed)
  seedNow.current = seed
  useEffect(() => {
    let alive = true
    const take = (title: unknown, lede: unknown, anchor: unknown, section: unknown) => setTold({ title: text(title), lede: text(lede), anchor: text(anchor), page: pageOf(section) || nav || '', seed: seedNow.current })
    const read = () => ipc().invoke<{ surfaceSection?: string; surfaceTitle?: string; surfaceLede?: string; surfaceAnchor?: string } | undefined>('shell.info').then(info => {
      if (!alive || !info) return
      take(info.surfaceTitle, info.surfaceLede, info.surfaceAnchor, info.surfaceSection)
    }, () => undefined)
    void read()
    const again = window.setTimeout(() => void read(), 400) // an older shell that sends no words in the opening message: main stores the slot just before it tells this view the surface, so once more in case this read came first
    // the words or the anchor change while the page stays (a search result on the page that is already open, a language change)
    const off = (ipc().onShell?.bind(ipc()) ?? (() => () => undefined))(m => {
      const push = m as unknown as { type?: string; section?: unknown; title?: unknown; lede?: unknown; anchor?: unknown }
      if (alive && push && push.type === 'settings-page') take(push.title, push.lede, push.anchor, push.section)
    })
    return () => { alive = false; window.clearTimeout(again); off() }
  }, [nav, seed])
  if (told.page === nav && told.title !== '' && told.seed === seed) return told
  if (seed && pageOf(seed.section) === nav && seed.title !== '') return seed
  return NO_WORDS
}

/** `embedded` is kept for callers written before the panel's own sheet was retired; every mount is the embedded page now. */
export function SettingsSheet(_props: { embedded?: boolean } = {}) {
  // the page the browser's Settings names (`surfaceSection`, a page id; a section id is looked up). The panel opens no Settings of its own
  // any more (98 D13: openSettings asks main to open this page), so nothing else names it.
  const nav = useApp(s => pageForSection(s.surfaceSection) ?? s.surfaceSection)
  const scroller = useRef<HTMLDivElement>(null)
  const sections = getRegistry().settings
  const allGroups = (nav && BROWSER_PAGES[nav] ? BROWSER_PAGES[nav] : []).map(id => sections.filter(s => s.id === id && !s.within)).filter(list => list.length > 0)
  // INS4 (founder ruling 13 Dec 2026): signed out on a build with an account service, an agent page shows the sign-in step in place of its content (ONE wrapper for every page). The page that
  // holds the account (its `plan` section, which draws the sign-in itself) keeps only that section; the browser's own settings pages are not drawn here and are not touched.
  useGateFeed()
  const gatePhase = useGatePhase()
  const signInFirst = useSignInFirst() || gatePhase !== 'ready' // INS13: unknown / failed is closed like signed out (the page that holds the account keeps its account section)
  // PLANS: the Plans page shows its plans signed out too (choosing one asks for the sign-in), as the page that holds the account keeps its sign-in
  const keeps = (id: string) => id === 'plan' || id === 'plans'
  const holdsAccount = allGroups.some(list => list.some(s => keeps(s.id)))
  const groups = signInFirst ? (holdsAccount ? allGroups.map(list => list.filter(s => keeps(s.id))).filter(list => list.length > 0) : []) : allGroups
  const words = usePageWords(nav, useApp(s => s.surfaceWords))
  const lead = groups[0]?.[0]
  // the page's own title and lede: the browser's words when it sent them (translated), else the section's own
  const title = words.title || (lead ? titleOf(lead) : '')
  const lede = words.title ? words.lede : lead?.description ?? ''
  useLayoutEffect(() => { if (scroller.current) scroller.current.scrollTop = 0 }, [nav]) // before paint, and before the landing below (25 Dec: a reset after it undid it)
  // a "Settings >" link or a search result that names a row or a section: scrolled into view once the page shows it (the page may still be drawing, so for a moment it looks again)
  const target = useApp(s => s.settingsSection)
  // PAY2: "See plans" and the account menu ask for the plan section, which is not the first on its page
  const anchor = words.anchor || (target === 'plan' ? 'settings-section-plan' : target && /^(behaviour-|settings-section-)/.test(target) ? target : '')
  // A3-06: a row inside a closed fold (Model > Advanced) is opened first, brought to the middle and given the focus; a whole section is scrolled to its start. 25 Dec: and kept in view while
  // the page settles (the blocks above it may still be loading), until the person scrolls, clicks or types
  useLayoutEffect(() => (anchor ? followAnchor(window, anchor, scroller.current) : undefined), [anchor, nav])
  return (
    <div className="ap-settings ap-settings--embedded" role="region" aria-label={tr("pn.settings.SettingsSheet.aciraSettings")} data-page={nav}>
      {/* 99 SET-2: the browser's own settings root (the page frame) holding its own scroller (`bs-main`) and column (`bs-page`): this view IS the page below the search field,
          so there is ONE scrollbar, the browser's, at the window edge, and the title and lede scroll away with the rows. */}
      <div className="ap-settings__frame browser-settings settings-acira" data-page={nav}>
        {/* what lies over the page's foot without moving it (Rules: the bar of unsaved changes) */}
        <div className="ap-settings__over" />
        <div ref={scroller} className="bs-main" data-page={nav}>
          <SettingsPageWordsContext.Provider value={{ title, lede, anchor }}>
          <div className="bs-page">
            {/* a page that draws its own head (Activity: the History page's head with a button on the right) reads the browser's words from the context */}
            {title && !lead?.ownHead && <h1 className="ap-page-title" data-testid="settings-title">{title}</h1>}
            {lede && !lead?.ownHead && <p className="st-lede ap-page-lede" data-testid="settings-lede">{lede}</p>}
            {gatePhase !== 'ready' && !holdsAccount && <GateWait phase={gatePhase} />}
            {gatePhase === 'ready' && signInFirst && !holdsAccount && <SignInFirst />}
            {groups.length === 0 && !signInFirst && <p className="ap-settings__lede">{tr("pn.settings.SettingsSheet.thisPartOfAciraS")}</p>}
            {groups.flatMap((list, gi) => list.map((s, i) => {
              const Body = s.Component
              const sectionTitle = titleOf(s)
              const id = i === 0 ? s.id : `${s.id}-${i}`
              return (
                <section key={id} id={`settings-section-${id}`} className="ap-section ap-settings__page" data-lead={gi === 0 || undefined} aria-label={sectionTitle}>
                  {gi > 0 && i === 0 && <h2 className="ap-settings__grouphead">{sectionTitle}</h2>}
                  {gi > 0 && i === 0 && s.description && <p className="ap-settings__lede">{s.description}</p>}
                  <ErrorBoundary label={sectionTitle}><Body /></ErrorBoundary>
                </section>
              )
            }))}
          </div>
          </SettingsPageWordsContext.Provider>
        </div>
      </div>
    </div>
  )
}
