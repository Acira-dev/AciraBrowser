// SPDX-License-Identifier: AGPL-3.0-only
// LEAK1: the wrapper Acira puts around untrusted page content for the MODEL (an opening marker "[UNTRUSTED" + origin + tag, and a closing marker "[/UNTRUSTED" + tag; this file only REMOVES them, it never writes one; written in agent/prefetch.ts, page-extract.ts, attachments.ts) must never be
// shown to the person: when a model echoes it into its own words the exact markers are removed from what is DISPLAYED and RECORDED, the words between them stay. Display / record only: what the model receives is
// unchanged. Only our exact grammar is removed (an opening with an origin AND a tag, a closing with a tag); nothing else is filtered ("[UNTRUSTED]" alone stays).
const MARKER = /\[UNTRUSTED origin=[^\]\n]{0,300}? tag=[^\s\]]{1,80}\]|\[\/UNTRUSTED tag=[^\s\]]{1,80}\]/g

/** The text without our exact envelope markers. */
export const stripEnvelopeMarkers = (text: string): string => (text.includes('UNTRUSTED') ? text.replace(MARKER, '') : text)

const OPENS = ['[UNTRUSTED origin=', '[/UNTRUSTED tag=']
const HOLD_MAX = 200

/** Streaming form: a marker cut by chunk boundaries is held (at most 200 characters) until its bracket closes, then removed whole; anything that turns out not to be a marker is flushed unchanged. */
export class EnvelopeStreamFilter {
  private pending = ''
  push(delta: string): string {
    const s = this.pending + delta
    this.pending = ''
    const at = s.lastIndexOf('[')
    if (at >= 0 && !s.includes(']', at) && s.length - at < HOLD_MAX) {
      const tail = s.slice(at)
      if (OPENS.some((o) => o.startsWith(tail) || tail.startsWith(o))) { this.pending = tail; return stripEnvelopeMarkers(s.slice(0, at)) }
    }
    return stripEnvelopeMarkers(s)
  }
  flush(): string {
    const out = stripEnvelopeMarkers(this.pending)
    this.pending = ''
    return out
  }
}
