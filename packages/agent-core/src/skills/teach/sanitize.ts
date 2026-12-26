// SPDX-License-Identifier: AGPL-3.0-only
// Text that comes from a page (button names, labels, titles) is data. Before it is stored or shown it is bounded, stripped
// of control and bidi characters, and flattened to one line.

const HIDDEN = new RegExp('[\\u0000-\\u001f\\u007f\\u200b-\\u200f\\u2028-\\u202e\\u2066-\\u2069\\ufeff]', 'g')

export function cleanText(input: unknown, max = 80): string {
  if (typeof input !== 'string') return ''
  return input.replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

/** A name that will be quoted inside a sentence: no quotes or brackets that could break out of it. */
export function quotable(input: unknown, max = 60): string {
  return cleanText(input, max).replace(/["`\\{}<>[\]]/g, "'").trim()
}

/** origin + path (query and fragment dropped: they carry tokens and typed data). http(s) only. */
export function safeUrl(input: unknown): string {
  if (typeof input !== 'string') return ''
  try {
    const u = new URL(input)
    return u.protocol === 'http:' || u.protocol === 'https:' ? `${u.origin}${u.pathname}` : ''
  } catch {
    return ''
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}
