// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW H2 (19 Dec 2026): a "Just a moment..." page that clears itself.
//
// Many ordinary sites (news, forums, shops) greet a new visitor with a full-page check that needs nobody: "Checking your browser before accessing...", "Verifying you are human. This may take a few
// seconds", "Performing security verification". The page runs its own script for a few seconds and then reloads into the real page; a person just waits. Before this, navigate / tabs open read the page in
// that moment, found the check, reported it as a robot check that is in the way, and the runtime handed the tab to the person (and kept the site's real page from the model for the rest of the run): a
// plain read of a public site failed, unattended runs stopped for a person who is not there.
//
// This only WAITS, up to SELF_CHECK_MAX_MS, for the page's own check to finish, and reads the page again. It never clicks, types, solves or works around anything: a check that shows a box or any other
// control for a person (a visible Turnstile / reCAPTCHA / hCaptcha widget, an image or text captcha) is handed back at once, exactly as before, and a check still showing after the wait is handed back too.

import { type HumanCheck, detectHumanCheckOnPage } from '../cdp/human-check'
import { waitForInteractive } from '../cdp/interactive-wait'
import type { PageSession } from '../cdp/page-sessions'
import { delay } from '../cdp/protocol'
import { registrableDomain } from '../policy/urls'

/** The longest a page's own check is waited for (they take 2 to 6 seconds; a check that needs a person never clears and is handed back after this). */
export const SELF_CHECK_MAX_MS = 8_000
const POLL_MS = 400

/** The words a self-clearing check page shows at its top. Only a page that says this is looked at: every other page costs nothing here. */
const INTERSTITIAL_WORDS = /just a moment|checking (your browser|if the site connection is secure)|verifying you are human|verify(ing)? that you are human|performing security verification|un instant|one moment|your browser will redirect|this process is automatic/i

/** Does the top of the page's outline read like a page that checks the browser by itself? (Text only; nothing is read from the page beyond what the snapshot already holds.) */
export function looksLikeSelfCheck(outline: string | undefined): boolean {
  return INTERSTITIAL_WORDS.test(String(outline ?? '').slice(0, 1_200))
}

/** True when the ONLY thing in the way is a full-page browser check (no widget, image or text captcha that a person must act on). */
export function onlyBrowserCheck(hc: HumanCheck): boolean {
  const active = hc.findings.filter((f) => f.state === 'active')
  return hc.blocking && active.length > 0 && active.every((f) => f.kind === 'cloudflare_challenge')
}

/**
 * If the page shows only such a check, wait (bounded) for it to clear and return `true` once the page is no longer showing it (the caller reads the page again); `false` when it never cleared,
 * a control for a person showed up, or the page was not such a check to begin with.
 */
export async function waitForSelfCheck(page: PageSession, signal: AbortSignal | undefined, outline: string | undefined, maxMs = SELF_CHECK_MAX_MS): Promise<boolean> {
  if (!looksLikeSelfCheck(outline)) return false
  let hc = await detectHumanCheckOnPage(page)
  if (!onlyBrowserCheck(hc)) return false
  const deadline = Date.now() + maxMs
  while (Date.now() < deadline && !signal?.aborted) {
    await delay(Math.min(POLL_MS, Math.max(0, deadline - Date.now())))
    hc = await detectHumanCheckOnPage(page)
    if (hc.blocking) {
      if (!onlyBrowserCheck(hc)) return false // a box for a person appeared: handed back as before
      continue
    }
    // the check is gone, or the page is mid-reload (a detection on a document that is being replaced reads as "nothing"): let the new page settle, then look once more
    await waitForInteractive(page, { signal, maxMs: Math.max(500, Math.min(4_000, deadline - Date.now())) })
    hc = await detectHumanCheckOnPage(page)
    if (!hc.blocking) return true
  }
  return false
}

// ---------------------------------------------------------------------------------------------
// REVIEW H6: a short page that moves on by itself
// ---------------------------------------------------------------------------------------------
//
// Link shorteners (t.co, redd.it), "Taking you to the post..." pages and meta-refresh pages show a few words and then send the tab on, a second or two later. The step used to end on the few words
// ("Redirecting...") and the model had to find out for itself that the page it wanted was one step further. Now a SHORT page (a few lines of outline) that either carries a `meta refresh` of at most
// 10 seconds or says in its words that it is moving on is given a bounded time to move; when the tab's address changes the page is read again. A page that stays is returned as it is after the wait.
// Long pages, and pages that do not say so, cost nothing here.

/** The outline of a page this short (its header line included) is a candidate. */
const SHORT_OUTLINE_CHARS = 900
const MOVE_ON_WORDS = /redirect|taking you|forwarding you|moving you|you are being|will be (?:redirected|taken)|one moment|please wait|just a moment|click here if (?:you are|you're) not|if you are not (?:redirected|taken)/i
/** How long a page that only says it is moving on is given (a script redirect usually fires within a second or two). */
export const MOVE_ON_WORDS_MS = 3_000
export const MOVE_ON_MAX_MS = 8_000

/** Seconds of a `meta http-equiv=refresh` on the page, or -1. Read-only. */
const META_REFRESH_JS = `(function(){var m=document.querySelector('meta[http-equiv="refresh" i]');if(!m)return -1;var n=parseFloat(String(m.getAttribute('content')||''));return isFinite(n)&&n>=0?n:-1})()`

async function evalNumber(page: PageSession, expression: string): Promise<number> {
  try {
    const r = await page.api.Runtime.evaluate({ expression, returnByValue: true })
    const v = (r as { result?: { value?: unknown } } | undefined)?.result?.value
    return typeof v === 'number' ? v : -1
  } catch {
    return -1
  }
}

async function addressOf(page: PageSession): Promise<string> {
  try {
    const r = await page.api.Runtime.evaluate({ expression: 'location.href', returnByValue: true })
    return String((r as { result?: { value?: unknown } } | undefined)?.result?.value ?? '')
  } catch {
    return ''
  }
}

/** The site of an address by the product's own site identity (public suffixes included: alice.github.io and evil.github.io are two sites). Only used to tell "the same site" from "another site". */
export function siteKey(url: string): string {
  try {
    return registrableDomain(new URL(url).hostname.toLowerCase())
  } catch {
    return url
  }
}

/**
 * When the tab moved on within the bounded wait: `{ to, sameSite }` (the address it is on now, and whether that is the same site the page was on). The caller reads the page again only for the same site.
 * Another site is NOT read here: the move was the page's own, not a step the task's rules judged, so the step ends with a note and the model's next snapshot of that page goes through the engine's
 * ordinary checks, exactly as the first look at any page does. undefined = it stayed.
 */
export async function waitForMoveOn(page: PageSession, signal: AbortSignal | undefined, outline: string | undefined): Promise<{ to: string; sameSite: boolean } | undefined> {
  const text = String(outline ?? '')
  if (!text.trim() || text.length > SHORT_OUTLINE_CHARS) return undefined
  const refreshSeconds = await evalNumber(page, META_REFRESH_JS)
  let waitMs = 0
  if (refreshSeconds >= 0 && refreshSeconds <= 10) waitMs = Math.min(MOVE_ON_MAX_MS, Math.round(refreshSeconds * 1000) + 2_500)
  else if (MOVE_ON_WORDS.test(text)) waitMs = MOVE_ON_WORDS_MS
  if (waitMs <= 0) return undefined
  const start = await addressOf(page)
  if (!start) return undefined
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline && !signal?.aborted) {
    await delay(Math.min(250, Math.max(0, deadline - Date.now())))
    const now = await addressOf(page)
    if (now && now !== start) {
      const sameSite = siteKey(now) === siteKey(start)
      if (sameSite) await waitForInteractive(page, { signal, maxMs: 4_000 })
      return { to: now, sameSite }
    }
  }
  return undefined
}

/** The sentence for a move to another site (the address is shown as the host only). */
export function movedToOtherSiteNote(to: string): string {
  let host = to
  try {
    host = new URL(to).hostname
  } catch {
    /* keep the text */
  }
  return `\nThis page sent the tab on to ${host.slice(0, 120)}. That page was not read in this step: take a snapshot of it if the task needs it.`
}

// ---------------------------------------------------------------------------------------------
// REVIEW OPEN-1 (ruled by the team, 19 Dec 2026): a page that shows only a loading message
// ---------------------------------------------------------------------------------------------

/** What a page says while it fills itself in, in a few languages (a whole line of the outline must be this and nothing else). */
const LOADING_LINE = /^\W*(?:loading|please wait|one moment|just a moment|chargement|cargando|wird geladen|laden|caricamento|carregando)\W*(?:\.{0,3}|…)?\W*$/i

/** The outline holds nothing but loading messages (and the page-position header): the page is probably still filling in. */
export function looksLikeSkeleton(outline: string | undefined): boolean {
  const quoted: string[] = []
  for (const line of String(outline ?? '').split(/\r?\n/)) {
    if (/^\s*\[Page position/.test(line) || !line.trim()) continue
    for (const m of line.matchAll(/"([^"]*)"/g)) quoted.push(m[1]!)
  }
  return quoted.length > 0 && quoted.length <= 3 && quoted.every((q) => q.length <= 40 && LOADING_LINE.test(q))
}

/** One plain sentence, no new tool or option: the model already has wait (for text) and read. */
export const STILL_FILLING_NOTE = '\nThe page shows only a loading message so far: it is probably still filling in. Call wait with for "text" and a word you expect on the finished page, or read it again in a moment.'
