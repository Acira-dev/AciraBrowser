// SPDX-License-Identifier: AGPL-3.0-or-later
// The page the person's browser lands on after signing in to an AI plan (the loopback redirect address). It tells the truth:
// "finishing" while Acira trades the code for a credential and checks it with the provider, then "connected" or "not connected"
// with the reason and what to do, driven by the SAME result that fills Settings, the model chip and onboarding (the sign-in service
// settles it; nothing here decides). Content is data (`LandingContent`); the HTML is plain, classed markup a designer can restyle
// by replacing `landingHtml`'s style block.
//
// The wording idea (finish the exchange before saying "signed in") follows pi-mono's callback-server.ts (MIT, Copyright (c) 2025 Mario
// Zechner) and BrowserOS's callback-server.ts (AGPL-3.0-or-later, Copyright 2025 BrowserOS). Modified for Acira.

import { ACIRA_MONO, landingMarkFor, type LandingMarkPath } from './landing-marks'

export type LandingState = 'received' | 'finishing' | 'connected' | 'failed'

/** What the page says. Plain words; never a token, a code or a response body. */
export interface LandingContent {
  state: LandingState
  /** "ChatGPT". */
  provider: string
  title: string
  /** connected: who/which plan; failed: why, in the provider's or Acira's own words. */
  detail?: string
  /** What to do next. */
  hint?: string
  /** The failed page's button: "Close" in a sign-in window, "Back to Acira" in a tab. */
  closeLabel?: string
}

/** Where the page asks how the sign-in is going. */
export const LANDING_STATUS_PATH = '/__acira/status'

/** The failed page's button asks the receiver to close the window or tab the sign-in opened (R101 N8). */
export const LANDING_CLOSE_PATH = '/__acira/close'

/** What to do after a failure, by error code (`SubscriptionErrorCode`). */
export function landingHintFor(code: string | undefined): string {
  switch (code) {
    case 'network':
      return 'Check your internet connection, then press the sign-in button in Acira again.'
    case 'not_eligible':
      return 'This account cannot be used by other apps. In Acira, choose another way to connect, such as an API key.'
    case 'denied':
      return 'Nothing was connected. You can try again from Acira whenever you like.'
    case 'cancelled':
      return 'You can start again from Acira.'
    case 'timeout':
    case 'expired':
      return 'Go back to Acira and press the sign-in button again.'
    default:
      return 'Go back to Acira and try again. If it keeps failing, choose another way to connect.'
  }
}

export function landingContent(state: LandingState, provider: string, o: { detail?: string; code?: string } = {}): LandingContent {
  switch (state) {
    case 'received':
      return { state, provider, title: `${provider} sign-in received`, detail: 'Acira is finishing the sign-in. Go back to Acira to see the result.' }
    case 'finishing':
      return { state, provider, title: `Finishing your ${provider} sign-in`, detail: 'Acira is checking it with the provider. This takes a few seconds.' }
    case 'connected':
      return { state, provider, title: `${provider} is connected to Acira`, ...(o.detail ? { detail: o.detail } : {}), hint: 'You can close this tab and go back to Acira.' }
    case 'failed':
      return { state, provider, title: `${provider} was not connected`, ...(o.detail ? { detail: o.detail } : {}), hint: landingHintFor(o.code) }
  }
}

/**
 * One sign-in's landing state. The loopback receiver sets "finishing" when the browser arrives; the sign-in service settles it with the
 * real result. The receiver keeps answering status requests until it is settled (see oauth-util `startLoopback`).
 */
export class SignInLanding {
  private current: LandingContent | undefined
  private done = false
  /** The label of the failed page's button ("Close" when the service opened a sign-in window). */
  closeLabel = 'Back to Acira'
  /** How long the receiver keeps answering after the result, so the failed page's button still works: the service sets it when it opened a window or tab (ms). */
  holdMs = 0
  private readonly closeAsked: Array<() => void> = []
  private readonly waiting = new Set<() => void>()

  constructor(readonly provider: string) {}

  /** The content to show now; undefined until the browser has arrived. */
  get content(): LandingContent | undefined {
    return this.current
  }

  /** The browser has arrived: a page was (or is being) shown. */
  get shown(): boolean {
    return this.current !== undefined
  }

  /** The page is waiting for a result. */
  get pending(): boolean {
    return this.current?.state === 'finishing' && !this.done
  }

  get settled(): boolean {
    return this.done
  }

  /** The browser arrived with a sign-in code: say "finishing" until the service settles it. */
  finishing(): LandingContent {
    if (!this.current) this.current = landingContent('finishing', this.provider)
    return this.current
  }

  connected(detail?: string): void {
    this.settle(landingContent('connected', this.provider, { ...(detail ? { detail } : {}) }))
  }

  failed(reason: string, code?: string): void {
    this.settle({ ...landingContent('failed', this.provider, { detail: reason, ...(code ? { code } : {}) }), closeLabel: this.closeLabel })
  }

  /** The failed page's button was pressed: the service closes the window or tab it opened. */
  onCloseRequested(cb: () => void): void {
    this.closeAsked.push(cb)
  }

  requestClose(): void {
    for (const cb of this.closeAsked.splice(0)) cb()
  }

  /** Runs once when the result is final (immediately when it already is). */
  onSettled(cb: () => void): void {
    if (this.done) cb()
    else this.waiting.add(cb)
  }

  private settle(next: LandingContent): void {
    if (this.done) return
    this.done = true
    this.current = next
    for (const cb of this.waiting) cb()
    this.waiting.clear()
  }
}

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)

// R101 UI-2 (spec 105 section 2.19, board 14): the page is the browser's own look in a page: the full-page --surface-alt, ONE centred 360 px unit (two 40 px plates, Acira and the
// provider, joined by the state mark), the title 17/24 560, the line 13/20 at 64 % ink, the hint 12/16 at 66 %. Light and dark follow prefers-color-scheme. The values below are
// copied from the browser's tokens (themeTokens of the Porcelain finish) because this page is served to whatever browser the person signed in with and cannot load them:
//   --surface-alt  <- --surface-alt   --text-1 <- --text-1   --ink <- --ink (31 31 31 light, 237 237 239 dark; plates are rgb(ink / .045) with an inset 1 px rgb(ink / .06))
//   --t2 / --t3    <- --menu-t2 (64 %) and --menu-t3 (66 % light, 58 % dark) of the ink     --ok <- --accent (#345ec5 / #9dbdff)     --bad <- --btn-danger-ink (#c42b1c / #ff8f85)
// Inter when the computer has it, otherwise the system face; no request leaves the page (no font, image or script from anywhere but this address).
const STYLE = `
:root{color-scheme:light dark;--bg:#f8f8f8;--text-1:rgb(0 0 0 / .88);--ink:31 31 31;--t2:rgb(31 31 31 / .64);--t3:rgb(31 31 31 / .66);--ok:#345ec5;--bad:#c42b1c}
@media (prefers-color-scheme:dark){:root{--bg:#242527;--text-1:#ededef;--ink:237 237 239;--t2:rgb(237 237 239 / .64);--t3:rgb(237 237 239 / .58);--ok:#9dbdff;--bad:#ff8f85}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:var(--bg);color:var(--text-1);font:400 13px/20px Inter,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
.acira-landing__card{width:360px;max-width:100%;text-align:center}
.acira-landing__pair{display:flex;align-items:center;justify-content:center;gap:12px}
.acira-landing__plate{display:grid;place-items:center;width:40px;height:40px;border-radius:8px;background:rgb(var(--ink) / .045);box-shadow:inset 0 0 0 1px rgb(var(--ink) / .06);color:var(--text-1)}
.acira-landing__plate svg{width:20px;height:20px}
.acira-landing__state{display:grid;place-items:center;width:24px;height:16px}
.acira-landing__state>*{grid-area:1/1;display:none}
body[data-state=finishing] .acira-landing__loader,body[data-state=received] .acira-landing__loader{display:block;color:var(--text-1)}
body[data-state=connected] .acira-landing__ok{display:block;color:var(--ok);animation:acira-in 180ms cubic-bezier(.23,1,.32,1) both}
body[data-state=failed] .acira-landing__bad{display:block;color:var(--bad);animation:acira-in 180ms cubic-bezier(.23,1,.32,1) both}
.acira-landing__close{display:none;margin:20px auto 0;height:32px;padding:0 16px;border-radius:6px;background:rgb(var(--ink) / .06);box-shadow:inset 0 0 0 1px rgb(var(--ink) / .08);color:var(--text-1);font:500 13px/32px Inter,system-ui,-apple-system,"Segoe UI",sans-serif;text-decoration:none}
body[data-state=failed] .acira-landing__close{display:block;width:max-content}
.acira-landing__loader circle{fill:currentColor}
body[data-state=finishing] .acira-landing__loader circle{animation:acira-dot 1.2s ease-in-out infinite;animation-delay:var(--d)}
.acira-landing__title{margin:20px 0 0;font:560 17px/24px Inter,system-ui,-apple-system,"Segoe UI",sans-serif;letter-spacing:-.005em}
.acira-landing__detail{margin:6px 0 0;color:var(--t2);overflow-wrap:anywhere;text-wrap:pretty}
.acira-landing__hint{margin:20px 0 0;font-size:12px;line-height:16px;color:var(--t3);text-wrap:pretty}
.acira-landing__detail:empty,.acira-landing__hint:empty{display:none}
@keyframes acira-dot{0%,100%{opacity:.2}40%{opacity:1}}
@keyframes acira-in{from{opacity:0;transform:scale(.8)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.acira-landing__loader circle{animation:none!important}.acira-landing__ok,.acira-landing__bad{animation:none!important}}
`

/** The loader's lit pattern (the browser's DotMatrix "loader": a diamond that breathes outward) as 14 px of 5x5 dots; each dot waits by its distance from the centre. */
const LOADER = [[0, 0, 1, 0, 0], [0, 1, 1, 1, 0], [1, 1, 1, 1, 1], [0, 1, 1, 1, 0], [0, 0, 1, 0, 0]]
const loaderSvg = (): string => `<svg class="acira-landing__loader" viewBox="0 0 14 14" width="14" height="14" aria-hidden="true">${LOADER.flatMap((row, r) => row.map((on, c) => (on ? `<circle cx="${(c + 0.5) * 2.8}" cy="${(r + 0.5) * 2.8}" r="0.98" style="--d:${(Math.abs(r - 2) + Math.abs(c - 2)) * 0.15}s"/>` : `<circle cx="${(c + 0.5) * 2.8}" cy="${(r + 0.5) * 2.8}" r="0.98" opacity=".2"/>`))).join('')}</svg>`
const okSvg = `<svg class="acira-landing__ok" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.25L6.5 11.25L12.5 4.75"/></svg>`
const badSvg = `<svg class="acira-landing__bad" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4.5 4.5L11.5 11.5M11.5 4.5L4.5 11.5"/></svg>`
const markSvg = (paths: LandingMarkPath[] | undefined): string =>
  paths
    ? `<svg viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true">${paths.map((p) => `<path d="${p.d}"${p.opacity !== undefined ? ` opacity="${p.opacity}"` : ''}${p.clipRule ? ` clip-rule="${p.clipRule}"` : ''}/>`).join('')}</svg>`
    : `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/></svg>`
const aciraSvg = `<svg viewBox="${ACIRA_MONO.viewBox}" fill="none" aria-hidden="true">${ACIRA_MONO.inner.replace(/<path /g, '<path fill="currentColor" ')}</svg>`

// The poller only reads the page's own status address and writes text; it holds no secret and runs only while the state is "finishing".
const SCRIPT = `
(function(){
  var body=document.body;
  if(body.getAttribute('data-state')!=='finishing')return;
  var tries=0;
  function put(sel,text){var el=document.querySelector(sel);if(el)el.textContent=text||'';}
  function tick(){
    tries++;
    if(tries>400)return;
    fetch(${JSON.stringify(LANDING_STATUS_PATH)},{cache:'no-store'}).then(function(r){return r.json();}).then(function(c){
      if(!c||!c.state)return;
      body.setAttribute('data-state',c.state);
      document.title=c.title||document.title;
      put('.acira-landing__title',c.title);put('.acira-landing__detail',c.detail);put('.acira-landing__hint',c.hint);if(c.closeLabel)put('.acira-landing__close',c.closeLabel);
      if(c.state==='finishing')setTimeout(tick,600);
    }).catch(function(){put('.acira-landing__detail','Acira stopped answering. Go back to Acira to see the result.');body.setAttribute('data-state','received');});
  }
  setTimeout(tick,500);
})();
`

/** The landing page for `c`. `poll`: while "finishing", the page asks the receiver for the result and updates itself. */
export function landingHtml(c: LandingContent, o: { poll?: boolean } = {}): string {
  const poll = o.poll === true && c.state === 'finishing'
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(c.title)}</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>${STYLE}</style></head><body class="acira-landing" data-state="${c.state}" data-provider="${escapeHtml(c.provider)}"><main class="acira-landing__card" role="status" aria-live="polite"><div class="acira-landing__pair" aria-hidden="true"><span class="acira-landing__plate">${aciraSvg}</span><span class="acira-landing__state">${loaderSvg()}${okSvg}${badSvg}</span><span class="acira-landing__plate">${markSvg(landingMarkFor(c.provider))}</span></div><h1 class="acira-landing__title">${escapeHtml(c.title)}</h1><p class="acira-landing__detail">${c.detail ? escapeHtml(c.detail) : ''}</p><p class="acira-landing__hint">${c.hint ? escapeHtml(c.hint) : ''}</p><a class="acira-landing__close" href="${LANDING_CLOSE_PATH}">${escapeHtml(c.closeLabel || 'Back to Acira')}</a></main>${poll ? `<script>${SCRIPT}</script>` : ''}</body></html>`
}
