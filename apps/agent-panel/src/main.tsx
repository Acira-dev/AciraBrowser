// SPDX-License-Identifier: AGPL-3.0-only
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// The browser's design source, in the browser's own order (80-design-system.md §15.3); the panel's layout CSS last.
import '@browser/fonts.css'
import 'virtual:browser/root-tokens.css'
import '@browser/styles/buttons.css'
import '@browser/styles/kbd.css'
import '@browser/styles/panels.css'
import '@browser/styles/transient.css'
import '@browser/components/PanelParts.css'
import '@browser/components/Segmented.css'
import '@browser/components/LineIcon.css'
import 'virtual:browser/agent.css'
// 100 §3.1: the browser's active border (a field gets no second line on focus: its ring is this) and the neutral primary (--np-*) the send button uses
import '@browser/styles/active-border.css'
import '@browser/styles/neutral-primary.css'
import './ui/styles.css'
import './ui/page.css'
import './ui/thread.css'
import './ui/cards.css'
import './ui/r101.css'
import './ui/r101-card.css'
import './ui/r101-chats.css'
import './ui/r101-fork.css'
import './ui/r101-shell.css'
import './ui/r101-edges.css'
import './ui/r101-wait.css'
import './ui/r101-bidi.css'
// The premium pass (CRAFT.md / PLAN.md in the pass's notes): the shared type and plate, the ground, then one sheet per lane. They override the
// sheets above, which nobody edits during the pass.
import './ui/premium/tokens.css'
import './ui/premium/ground.css'
import './ui/premium/thread.css'
import './ui/premium/menus.css'
import './ui/premium/cards.css'
import './ui/premium/lists.css'
import './ui/premium/notices.css'
// the redesigned agent conversation (RULED 12 Dec 2026 by the founder): after every conversation sheet, before the floating material
import './ui/premium/design.css'
// DSNB1: the running view's checklist nodes, the live line's place, Acira's own pause, a few small dark-frame fixes (after design.css, same scope)
import './ui/premium/dsn2.css'
// MOTION-B: the one shared button press, after every sheet that styles a button
import './ui/motion/b-press.css'
// ALIGN-B: the cards on the panel's grid (after every sheet that sets a card's inset)
import './ui/motion/b-align.css'
import './ui/premium/dsnb8.css'
import './ui/premium/dsnb8b.css'
import './ui/premium/dsnb9.css'
import './ui/premium/dsnb10.css'
import './ui/premium/dsnb13.css'
import './ui/premium/block-holds.css'
// the founder's design of 21 Dec 2026: the ground, the head, the chat, the start, the dock (after every older sheet)
import './ui/look.css'
// R101 FROST: the one floating material (menus, popovers, dialogs, toasts): after every component sheet
import './ui/r101-frost.css'
import { installScrollers } from './ui/scrollers'
import { installDisclosureMotion } from '@browser/ui/disclosureMotion'
import { installPickSide } from './ui/pickSide'
import { installStackRows } from './ui/stackRows'
import { installHoleUnder } from './ui/holeUnder'
import { applyAppearance } from './ui/tokens'
import { ensureAgentMessages, initLocale, setAiName } from '@browser/i18n'
import { reloadOnLanguageSwitch } from './ui/tr'

async function boot() {
  applyAppearance(matchMedia('(prefers-color-scheme: dark)').matches)
  // the last language used, else the system's, before any module of the app runs (module-level tables word their strings when they load); the shell's setting follows with the appearance and a different one reloads the panel
  await initLocale()
  // the panel is the agent's own page: its messages (a file of their own, kept out of the browser's catalogs) before any module of the app runs
  await ensureAgentMessages()
  reloadOnLanguageSwitch()
  // `npm run dev` in a normal browser: scripted backend instead of the Electron bridge (never shipped in the production bundle).
  if (import.meta.env.DEV && !window.aciraAgent) {
    const { installMockBridge } = await import('./ipc/mock')
    const q = new URLSearchParams(location.search)
    installMockBridge({ providers: q.has('nomodel') ? [] : [{ id: 'prov-1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
  }
  const { App } = await import('./app/App')
  // premium pass: the AI the chat on screen uses ("Claude", "ChatGPT") is the actor in every sentence that has an {ai} twin (i18n t); no AI connected keeps the sentences about Acira
  const [{ appStore }, { aiNameOf }] = await Promise.all([import('./state/app'), import('./features/model/aiIdentity')])
  const sync = () => setAiName(aiNameOf(appStore.get()))
  sync()
  appStore.subscribe(sync)
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
  installScrollers() // the browser's scrollbars and scroll-edge fade for every agent scroller (ui/scrollers.ts)
  installPickSide() // a Settings list opens to the side it fits, and grows from its box
  installStackRows() // ALIGN 22: answer buttons that do not fit one line stack full width
  installHoleUnder() // what lies under a see-through menu (a chat row's, the answer's More) has a hole of its shape, so nothing is read through it (ui/holeUnder.ts)
  installDisclosureMotion() // native disclosures (<details>) open and close with the browser's own sweep, never a cut (founder S19)
}

void boot()
// an earlier pass: the page waits for the browser's look (index.html data-look="pending"); this only keeps a page that never gets one (the browser's answer lost, a page opened outside the browser) from staying blank
setTimeout(() => document.documentElement.removeAttribute('data-look'), 1500)
