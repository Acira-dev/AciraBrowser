// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browseros-agent/apps/server/src/agent/format-message.ts (sanitizeForPrompt), AGPL-3.0-or-later; modified for Acira.
//
// Page-derived strings (tab titles, URLs) and user-supplied labels that are interpolated into the
// system prompt go through this first. The prompt is only a hint (the policy gate is the real
// control, see 12-security.md), but there is no reason to hand a page a free injection point.
// R101 S2: the delimiter list below is only this file's own extras; the shared neutralizer (policy/sanitize.ts: legacy role tags, tool-protocol markup,
// template tokens, turn labels, disguised variants) runs after it, so prompt text and enveloped page text are cleaned by one rule set.

import { neutralize } from '../policy/sanitize'

/** Zero-width, bidi-control, BOM and the Unicode Tag block (ASCII smuggling). */
const INVISIBLE = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]|[\u{E0000}-\u{E007F}]/gu
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g

/** Tags / markers that could forge prompt structure or the untrusted envelope. */
const DELIMITERS: RegExp[] = [
  /<\/?\s*(?:system|assistant|user|human|tool|developer|instructions?|AGENT_PROMPT|security|role|context|browsing|execution|style|accounts|memory|user_preferences|page_context|tab|read|outline|budget_notice|untrusted[a-z_]*)\b[^>]*>/gi,
  /\[\/?\s*(?:INST|SYS|SYSTEM|UNTRUSTED[A-Z_]*|END_UNTRUSTED[A-Z_]*)\b[^\]]*\]/gi,
  /<\|[^|>]{1,40}\|>/g,
  /^\s*(?:system|assistant|developer)\s*:/gim,
]

export function sanitizeForPrompt(input: unknown, maxLength = 200): string {
  if (input === undefined || input === null) return ''
  let text = String(input).normalize('NFKC')
  text = text.replace(INVISIBLE, '').replace(CONTROL, ' ')
  for (const pattern of DELIMITERS) text = text.replace(pattern, '[neutralized]')
  text = neutralize(text).replace(/\s+/g, ' ').trim()
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text
}

/** Multi-line variant for user-authored instruction blocks: keeps newlines, neutralizes structure. */
export function sanitizeBlockForPrompt(input: unknown, maxLength = 4000): string {
  if (input === undefined || input === null) return ''
  let text = String(input).normalize('NFKC')
  // CONTROL excludes tab and newline, so they survive in block text.
  text = text.replace(INVISIBLE, '').replace(CONTROL, '')
  for (const pattern of DELIMITERS) text = text.replace(pattern, '[neutralized]')
  text = neutralize(text).trim()
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text
}
