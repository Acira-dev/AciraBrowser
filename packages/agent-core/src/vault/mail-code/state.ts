// SPDX-License-Identifier: AGPL-3.0-only
// Mail codes: the small amount of run state. When the page first asked for a code in a run, how often the vault tried on a site, and the setting that switches the feature on.
// Memory only. Nothing here ever holds a code (the used-once list holds short hashes of mails).

import { pageHost, siteOfHost } from './domains'

/** Settings > Vault, "Fill sign-in codes from my mail". OFF by default, and while it is off the tool is not offered and the shell refuses too. */
export const MAIL_CODES_SETTING = 'mailCodes'

let enabledFn: () => boolean = () => false
let managedFn: (() => boolean | undefined) | undefined

/** Composition hook for an organisation's forced value (`managedSetting('vault.mailCodes')`). Only OFF counts: a managed value can only make this stricter, never switch the feature on for the person. */
export function configureManagedMailCodes(fn: (() => boolean | undefined) | undefined): void {
  managedFn = fn
}

/** Composition hook: `configureMailCodes(() => settings.get('mailCodes', false) === true)`. */
export function configureMailCodes(fn: () => boolean): void {
  enabledFn = fn
}

/** An organisation switched the feature off (managed policy): the shell asks this on top of the person's own setting. */
export function mailCodesManagedOff(): boolean {
  try {
    return managedFn?.() === false
  } catch {
    return true // a failing read of the organisation's setting is OFF
  }
}

/** The global switch, read live (a flip takes effect on the next step). A failing read is OFF. */
export function mailCodesEnabled(): boolean {
  try {
    if (managedFn?.() === false) return false // a managed OFF beats the person's ON
    return enabledFn() === true
  } catch {
    return false
  }
}

const TTL_MS = 60 * 60_000
const asked = new Map<string, number>()
const attempts = new Map<string, number[]>()
const used: string[] = []

/** Attempts per run and site, and the pause between them: a code request is never a retry loop. */
export const MAX_ATTEMPTS_PER_SITE = 4
export const MIN_GAP_MS = 5_000

function siteKey(runId: string, tabId: string, pageUrl: string): string {
  return `${runId}|${tabId}|${siteOfHost(pageHost(pageUrl))}`
}

function prune(now: number): void {
  for (const [key, at] of asked) if (now - at > TTL_MS) asked.delete(key)
  for (const [key, list] of attempts) {
    const fresh = list.filter((t) => now - t <= TTL_MS)
    if (fresh.length) attempts.set(key, fresh)
    else attempts.delete(key)
  }
}

/** The page of this tab asked for a code (the first time in this run): remembered; later calls keep the first moment. Returns the moment kept. */
export function noteCodeAsked(runId: string, tabId: string, pageUrl: string, at: number = Date.now()): number {
  prune(Date.now())
  const key = siteKey(runId, tabId, pageUrl)
  const before = asked.get(key)
  if (before !== undefined) return before
  asked.set(key, at)
  return at
}

export function codeAskedAt(runId: string, tabId: string, pageUrl: string): number | undefined {
  return asked.get(siteKey(runId, tabId, pageUrl))
}

/** A later request for a NEW code (the person pressed "send again", or a first code was refused): the moment moves forward so an older mail cannot be used again. */
export function renewCodeAsked(runId: string, tabId: string, pageUrl: string, at: number = Date.now()): void {
  asked.set(siteKey(runId, tabId, pageUrl), at)
}

/** May the vault try again on this site now? */
export function attemptAllowed(runId: string, pageUrl: string, now: number = Date.now()): 'ok' | 'too_soon' | 'too_many' {
  const list = attempts.get(`${runId}|${siteOfHost(pageHost(pageUrl))}`) ?? []
  if (list.length >= MAX_ATTEMPTS_PER_SITE) return 'too_many'
  const last = list[list.length - 1]
  if (last !== undefined && now - last < MIN_GAP_MS) return 'too_soon'
  return 'ok'
}

export function noteAttempt(runId: string, pageUrl: string, now: number = Date.now()): void {
  const key = `${runId}|${siteOfHost(pageHost(pageUrl))}`
  attempts.set(key, [...(attempts.get(key) ?? []), now])
}

/** Mail keys that were used: a mail is used once. App-wide, bounded. */
export function usedMailKeys(): ReadonlySet<string> {
  return new Set(used)
}

export function rememberUsedMail(key: string): void {
  if (!used.includes(key)) used.push(key)
  while (used.length > 200) used.shift()
}

export function forgetMailCodeRun(runId: string): void {
  for (const key of [...asked.keys()]) if (key.startsWith(`${runId}|`)) asked.delete(key)
  for (const key of [...attempts.keys()]) if (key.startsWith(`${runId}|`)) attempts.delete(key)
}

export function resetMailCodeState(): void {
  asked.clear()
  attempts.clear()
  used.length = 0
  enabledFn = () => false
}
