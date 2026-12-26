// SPDX-License-Identifier: AGPL-3.0-only
// W-GAPS-C (4.2 / N10): secrets a page DISPLAYS as text, beyond the key / card / JWT / PEM shapes of redaction.ts: recovery and backup codes, IBANs, and one-time / magic links.
// Pure, deterministic shapes (never a model's reading). `redactPatterns` calls `redactDisplayed`, so the same words are hidden from the model's page text, the activity log, the audit log, memory
// notes and skills. The page-side twin (the same shapes, run on text nodes before a screenshot or a replay frame) is desktop/agent/text-mask.cjs; a test keeps the two in step.

import type { RedactionKind } from './redaction'

/** ISO 13616 mod-97 check of an IBAN (spaces allowed). */
export function ibanValid(raw: string): boolean {
  const s = raw.replace(/\s+/g, '').toUpperCase()
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false
  const rearranged = s.slice(4) + s.slice(0, 4)
  let rem = 0
  for (const ch of rearranged) {
    const v = ch >= 'A' ? ch.charCodeAt(0) - 55 : ch.charCodeAt(0) - 48
    rem = (v > 9 ? rem * 100 + v : rem * 10 + v) % 97
  }
  return rem === 1
}

const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g
// A value in a link's query that is a credential: its name says so, and it is long enough not to be a plain word. `code` / `key` / `sig` are common names: they need a longer value.
const LINK_PARAM_STRONG = /([?&](?:token|access_token|id_token|refresh_token|otp|magic|magic_link|magiclink|auth|session|sid|jwt|apikey|api_key|secret|password|pwd|reset|verify|verification|ticket|login_token|invite)=)([A-Za-z0-9_\-.~%+/=]{16,})/gi
const LINK_PARAM_WEAK = /([?&](?:code|key|sig|signature|hash)=)([A-Za-z0-9_\-.~%+/=]{24,})/gi
// a long token as a path segment after a credential-flavoured word: /reset/<token>, /verify/<token>, /magic/<token>
const LINK_PATH = /(\/(?:reset|verify|confirm|activate|magic|invite|recover|unsubscribe)[-_a-z]*\/)([A-Za-z0-9_-]{24,})/gi
const RECOVERY_LABEL = /\b(?:recovery|backup|reset|emergency|rescue)[ -]?(?:codes?|keys?)\b/gi
// code shapes: two or three groups of 4 to 6 letters / digits with a digit somewhere (GitHub, Dropbox, Discord), or 8 to 10 digits (Google, Microsoft)
const RECOVERY_CODE = /\b(?=[A-Za-z0-9-]*\d)[A-Za-z0-9]{4,6}(?:[- ][A-Za-z0-9]{4,6}){1,2}\b|\b\d{8,10}\b/g
const RECOVERY_WINDOW = 800

export interface DisplayedSecretResult {
  text: string
  hits: RedactionKind[]
}

/** Replace displayed secrets with [REDACTED:<kind>]: iban, recovery (codes listed after a "recovery / backup codes" label), link (credential value in a link). */
export function redactDisplayed(input: string): DisplayedSecretResult {
  if (!input || input.length < 8) return { text: input, hits: [] }
  const hits = new Set<RedactionKind>()
  let text = input
  // recovery codes: the codes listed after the label (the label itself is kept: it tells what was hidden)
  const labels: number[] = []
  for (const m of text.matchAll(RECOVERY_LABEL)) labels.push((m.index ?? 0) + m[0].length)
  if (labels.length > 0) {
    let out = ''
    let cursor = 0
    for (const start of labels) {
      if (start < cursor) continue
      const end = Math.min(text.length, start + RECOVERY_WINDOW)
      out += text.slice(cursor, start)
      out += text.slice(start, end).replace(RECOVERY_CODE, () => {
        hits.add('recovery')
        return '[REDACTED:recovery]'
      })
      cursor = end
    }
    text = out + text.slice(cursor)
  }
  text = text.replace(IBAN, (m) => {
    if (!ibanValid(m)) return m
    hits.add('iban')
    return '[REDACTED:iban]'
  })
  for (const re of [LINK_PARAM_STRONG, LINK_PARAM_WEAK, LINK_PATH]) {
    text = text.replace(new RegExp(re.source, re.flags), (_m, lead: string) => {
      hits.add('link')
      return `${lead}[REDACTED:link]`
    })
  }
  return { text, hits: [...hits] }
}
