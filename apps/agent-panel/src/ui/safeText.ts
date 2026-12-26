// SPDX-License-Identifier: AGPL-3.0-only
// Page-derived and model-derived text is data. Before it is quoted in a card it loses the characters that can reorder or hide
// what a person reads (bidi overrides, isolates, zero-width and invisible format characters, the tag block), and any domain is
// shown in its punycode form so a look-alike (IDN) host cannot pass as the real one. R's sanitizeValue does the same at the
// source; the panel repeats it because MCP, phone and other producers reach the same cards (defence in depth).

import { revealHidden } from '../../../../packages/agent-core/src/runtime/visible-text'

/** Soft hyphen, Arabic letter mark, Mongolian vowel separator, zero-width and directional marks (U+200B-200F), bidi embeddings and
 *  overrides (U+202A-202E), word joiner and invisible operators (U+2060-2064), isolates and deprecated format controls (U+2066-206F),
 *  the byte order mark and the Unicode tag block. */
const INVISIBLE = /[­؜᠎​-‏‪-‮⁠-⁯﻿\u{E0000}-\u{E007F}]/gu

export const stripInvisible = (s: string): string => s.replace(INVISIBLE, '')

/** B6: for what a step TYPES or SENDS (never taken out: it goes with the rest): a character the person could not see is written as a visible code, and the joiners emoji and joining scripts need stay.
 *  The core's own function, so the card and the runtime agree (the runtime has already written the codes; this repeats it for other producers). */
export const showHidden = (s: string): string => revealHidden(s).text
export const holdsHidden = (s: string): boolean => revealHidden(s).hidden > 0

/** Only the characters that REORDER text (embeddings, overrides, isolates) and the invisible tag block: for running prose such as an
 *  assistant answer, where a left-to-right / right-to-left mark is legitimate in Arabic or Hebrew text. */
const REORDERING = /[‪-‮⁦-⁩\u{E0000}-\u{E007F}]/gu
export const stripReordering = (s: string): string => s.replace(REORDERING, '')

/** A host (or a URL, or `host/path`) reduced to its hostname in ASCII (punycode for an international name). */
export function punyHost(value: string): string {
  const v = stripInvisible(value).trim()
  if (!v) return ''
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`).hostname.replace(/^www\./, '')
  } catch {
    return v.slice(0, 60)
  }
}

/** An http(s) URL for display: the host in punycode, no credentials, capped. Anything else is returned cleaned and capped. */
export function displayUrl(value: string, max = 200): string {
  const v = stripInvisible(value).replace(/\s+/g, ' ').trim()
  if (!/^https?:\/\//i.test(v)) return v.slice(0, max)
  try {
    const u = new URL(v)
    return `${u.protocol}//${u.hostname}${u.port ? `:${u.port}` : ''}${u.pathname}${u.search}`.slice(0, max)
  } catch {
    return v.slice(0, max)
  }
}
