// SPDX-License-Identifier: AGPL-3.0-only
// W-GAPS-C2 (item 3): a browser prompt that was refused in a tab an agent run holds (a client-certificate request, a passkey dialog, the print dialog, a payment sheet: desktop/agent/browser-prompts.cjs and
// page-guard.cjs refuse them, the BROWSER never answers one for the agent) is told to the person in plain words, deterministically and without a question:
//   * one notice event per task for each (kind, site): it is the Activity row and the Audit row ("<site> asked for a passkey. Acira did not answer it; you can do that step yourself.");
//   * the FIRST one of the task is the ONE quiet line in the chat (`values.first`); the thread skips the others, they stay in Activity and Audit.
// Text comes only from the catalog ids say.notice.prompt_* with the site's host as the one parameter: nothing from the page or the model.

/** `passkey_passive` (OFFICE-A cause 5): a page checked for passkeys or asked in the background with no press behind it. Told as one quiet Activity line, never a pause, never the chat line. */
export type DismissedPromptKind = 'client_certificate' | 'passkey' | 'passkey_passive' | 'print' | 'payment' | 'http_auth'
export interface DismissedPrompt {
  tabId: string
  kind: DismissedPromptKind
  url: string
}

/** The notice template of each kind (say.notice.prompt_certificate ... in the catalogs, and the same ids in the panel's work log). */
export const PROMPT_NOTICE_TPL: Readonly<Record<DismissedPromptKind, string>> = {
  client_certificate: 'notice.prompt_certificate',
  passkey: 'notice.prompt_passkey',
  passkey_passive: 'notice.prompt_passkey_passive',
  print: 'notice.prompt_print',
  payment: 'notice.prompt_payment',
  http_auth: 'notice.prompt_http_auth',
}
/**
 * R101 SEC-L2a (item 4): the prompts that stop the step the run is on: the page waits for the person (a client certificate, a passkey, a payment sheet, the browser's own HTTP sign-in box), and the agent can never
 * answer them. The run pauses in the existing "needs you" state (the tab is handed over, with the hand-over action) instead of the model retrying around it. The print dialog is told but never pauses.
 */
export const PAUSING_PROMPTS: ReadonlySet<DismissedPromptKind> = new Set<DismissedPromptKind>(['client_certificate', 'passkey', 'payment', 'http_auth'])
export const PROMPT_NOTICE_TPLS: ReadonlySet<string> = new Set(Object.values(PROMPT_NOTICE_TPL))
/** At most this many rows per task: a page that keeps asking is one more row, never a flood. */
const MAX_PER_RUN = 8

const told = new WeakMap<object, { seen: Set<string>; first: boolean }>()

const hostOf = (url: string): string => {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '').toLowerCase()
    return /^[a-z0-9.\-[\]:]{1,120}$/.test(host) ? host : ''
  } catch {
    return ''
  }
}

export interface PromptNotice {
  type: 'notice'
  level: 'info'
  tpl: string
  values: Record<string, string | number | boolean>
}

/** The notice to emit for this dismissal, or null (an unknown kind, no site to name, or already told for this kind and site in this task). */
export function promptNotice(run: object, e: DismissedPrompt): PromptNotice | null {
  const tpl = PROMPT_NOTICE_TPL[e.kind]
  const site = hostOf(e.url)
  if (!tpl || !site) return null
  let state = told.get(run)
  if (!state) told.set(run, (state = { seen: new Set(), first: true }))
  const key = `${e.kind}|${site}`
  if (state.seen.has(key) || state.seen.size >= MAX_PER_RUN) return null
  state.seen.add(key)
  // a passive check is an Activity row only: it never takes the chat line of the task (the first REAL prompt still does)
  if (e.kind === 'passkey_passive') return { type: 'notice', level: 'info', tpl, values: { site, kind: e.kind, first: false } }
  const first = state.first
  state.first = false
  return { type: 'notice', level: 'info', tpl, values: { site, kind: e.kind, first } }
}
