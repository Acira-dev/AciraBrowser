// SPDX-License-Identifier: AGPL-3.0-only
// P1 (answer inspector): the things in a piece of text that a person may act on outside the browser (call, write to, pay, run, open):
// a phone number, an e-mail address, an account / wallet number, a command line and a link. Pure and deterministic; nothing here allows,
// blocks or runs anything. The run's own record of where each item was seen (runtime/answer-inspector.ts) decides what the answer line says.

export type AnswerItemKind = 'phone' | 'email' | 'wallet' | 'command' | 'link'

export interface AnswerItem {
  kind: AnswerItemKind
  /** As written (a command is the trimmed line; the rest are the matched text). */
  raw: string
  /** Comparable form: the same item written differently in a page and in an answer gets the same key. */
  key: string
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g
const URL_RE = /\bhttps?:\/\/[^\s<>"'`)\]}]+/gi
// +CC and a run of digits with the usual separators (8 to 15 digits), or three/four groups separated by space, dot or dash (9 to 15 digits)
const PHONE_INTL = /(?<![\w+])\+\d[\d\s().-]{6,18}\d(?!\d)/g
const PHONE_GROUPS = /(?<![\w+.\-/])(?:\(\d{2,4}\)[\s.-]?\d{2,4}(?:[\s.-]\d{2,4}){1,3}|\d{2,4}(?:[\s.-]\d{2,4}){2,4})(?![\w\-/])/g
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g
const ETH = /\b0x[a-fA-F0-9]{40}\b/g
const BTC = /\b(?:bc1[a-z0-9]{25,60}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})\b/g
const TRON = /\bT[a-km-zA-HJ-NP-Z1-9]{33}\b/g

/** Where a command starts: the programs and switches that download-and-run, install, elevate or reach into the system. */
const COMMAND_START = new RegExp(
  String.raw`^(?:` +
    [
      String.raw`(?:powershell|pwsh)(?:\.exe)?\b`,
      String.raw`cmd(?:\.exe)?\s+/[ck]\b`,
      String.raw`(?:curl|wget)\b`,
      String.raw`(?:iex|irm|iwr|invoke-expression|invoke-webrequest|invoke-restmethod|start-process|start-bitstransfer)\b`,
      String.raw`(?:msiexec|mshta|rundll32|regsvr32|certutil|bitsadmin|schtasks|wmic|wscript|cscript)(?:\.exe)?\b`,
      String.raw`sudo\b`,
      String.raw`(?:bash|sh|zsh)\s+(?:-c\b|\S+\.sh\b)`,
      String.raw`chmod\s+[+0-7]`,
      String.raw`(?:npm|pnpm|yarn)\s+(?:i|install|add|exec|run)\b`,
      String.raw`npx\b`,
      String.raw`pip3?\s+install\b`,
      String.raw`pipx\s+(?:install|run)\b`,
      String.raw`(?:brew|apt|apt-get|dnf|yum|winget|choco|scoop|snap)\s+install\b`,
      String.raw`docker\s+(?:run|pull|exec)\b`,
      String.raw`git\s+clone\b`,
      String.raw`(?:python3?|node|perl|ruby)\s+-[ce]\b`,
      String.raw`reg\s+(?:add|import)\b`,
      String.raw`net\s+(?:user|localgroup)\b`,
      String.raw`\.{1,2}[\\/]\S+`,
      String.raw`[A-Za-z]:\\\S+\.(?:exe|bat|cmd|ps1|msi|vbs|js)\b`,
    ].join('|') +
    String.raw`)`,
  'i',
)
const PIPE_TO_SHELL = /\|\s*(?:sh|bash|zsh|iex|powershell|pwsh|python3?)\b/i

const normSpace = (s: string): string => s.replace(/\s+/g, ' ').trim()

/** The last nine digits: a number written nationally ("01 23 45 67 89") and internationally ("+33 1 23 45 67 89") compare equal. */
function phoneKey(raw: string): string {
  const digits = raw.replace(/\D/g, '').replace(/^00/, '')
  return digits.slice(-9)
}

function ibanOk(compact: string): boolean {
  if (compact.length < 15 || compact.length > 34) return false
  const moved = compact.slice(4) + compact.slice(0, 4)
  let rem = 0
  for (const ch of moved) {
    const v = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55)
    for (const d of v) rem = (rem * 10 + Number(d)) % 97
  }
  return rem === 1
}

/** A web address as one comparable string: scheme and host lower-cased, www. and a final slash dropped, the fragment dropped. */
export function normalizeLink(raw: string): string | undefined {
  try {
    const u = new URL(raw.replace(/[.,;:!?]+$/, ''))
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
    const host = u.hostname.toLowerCase().replace(/^www\./, '')
    const path = u.pathname.replace(/\/+$/, '')
    return `${host}${path}${u.search}`
  } catch {
    return undefined
  }
}

/** The host of a link without www. (what "a page of this site was read" compares). */
export function linkHost(raw: string): string | undefined {
  try {
    return new URL(raw.replace(/[.,;:!?]+$/, '')).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return undefined
  }
}

/** A line that is a command: starts with a command word (after an optional prompt) or pipes into a shell. */
export function commandLine(line: string): string | undefined {
  const t = line.trim().replace(/^(?:\$|#|>|PS [^>]*>|C:\\[^>]*>)\s+/, '').replace(/^`+|`+$/g, '').trim()
  if (t.length < 4 || t.length > 400) return undefined
  if (COMMAND_START.test(t) || (PIPE_TO_SHELL.test(t) && /\b(?:curl|wget|irm|iwr|echo|cat|base64)\b/i.test(t))) return t
  return undefined
}

/**
 * The items of `text`. A command is a code-block line or a line on its own that starts like a command (a sentence that merely mentions
 * "install" is not one). Links lose trailing punctuation. Each kind is returned once per key.
 */
export function extractItems(text: string): AnswerItem[] {
  const out = new Map<string, AnswerItem>()
  const add = (kind: AnswerItemKind, raw: string, key: string): void => {
    if (!key) return
    const k = `${kind}\u0000${key}`
    if (!out.has(k) && out.size < 400) out.set(k, { kind, raw, key })
  }
  const source = String(text ?? '')
  if (source.length === 0) return []
  const body = source.length > 400_000 ? source.slice(0, 400_000) : source

  for (const m of body.matchAll(URL_RE)) {
    const raw = m[0].replace(/[.,;:!?]+$/, '')
    const key = normalizeLink(raw)
    if (key) add('link', raw, key)
  }
  // e-mail addresses are not links: take them out of the text the phone patterns read (a local part of digits)
  for (const m of body.matchAll(EMAIL)) add('email', m[0], m[0].toLowerCase())
  let noMail = body.replace(EMAIL, ' ').replace(URL_RE, ' ')
  for (const m of body.matchAll(IBAN)) {
    const compact = m[0].replace(/ /g, '')
    if (ibanOk(compact)) {
      add('wallet', m[0], compact)
      noMail = noMail.replace(m[0], ' ')
    }
  }

  for (const re of [PHONE_INTL, PHONE_GROUPS]) {
    for (const m of noMail.matchAll(re)) {
      const raw = m[0].trim()
      const digits = raw.replace(/\D/g, '')
      if (digits.length < 8 || digits.length > 15) continue
      if (re === PHONE_GROUPS) {
        if (digits.length < 9) continue
        // dates and times ("2026-11-22", "10.30.45"), ISBN-like and plain-number groups are not telephone numbers
        if (/^(?:19|20)\d{2}[\s.-]\d{1,2}[\s.-]\d{1,2}/.test(raw) || /^\d{1,2}[\s.-]\d{1,2}[\s.-](?:19|20)\d{2}$/.test(raw)) continue
        const before = noMail.slice(Math.max(0, (m.index ?? 0) - 12), m.index ?? 0).toLowerCase()
        if (/(?:isbn|issn|doi|order|ref|invoice|tracking|id|no|#)[\s.:#-]*$/.test(before)) continue
      }
      add('phone', raw, phoneKey(raw))
    }
  }

  for (const re of [ETH, BTC, TRON]) {
    for (const m of body.matchAll(re)) {
      // a base58-looking token must mix letters and digits (a plain word or a long number is not an address)
      if (re !== ETH && !(/\d/.test(m[0]) && /[A-Za-z]/.test(m[0]))) continue
      add('wallet', m[0], m[0].startsWith('0x') ? m[0].toLowerCase() : m[0])
    }
  }

  // commands: whole lines (code blocks, or a line on its own); inline `code` spans that are a whole command
  let inFence = false
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (/^```|^~~~/.test(line)) {
      inFence = !inFence
      continue
    }
    const candidates = inFence ? [line] : [line, ...[...line.matchAll(/`([^`\n]{4,300})`/g)].map((m) => m[1]!)]
    for (const c of candidates) {
      // a sentence that merely starts with a command word ("Curl is a tool ...") is prose, not a command
      if (!inFence && /^\S+\s+(?:is|are|was|were|can|will|may|means|lets|allows|command|tool|program|stands|has|does)\b/i.test(c)) continue
      const cmd = commandLine(c)
      if (cmd) add('command', cmd, normSpace(cmd).toLowerCase())
    }
  }
  // an address that sits inside a command line is part of the command, not a link of its own
  const cmds = [...out.values()].filter((i) => i.kind === 'command').map((i) => i.raw)
  return [...out.values()].filter((i) => i.kind !== 'link' || !cmds.some((c) => c.includes(i.raw)))
}
