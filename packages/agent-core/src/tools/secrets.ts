// SPDX-License-Identifier: AGPL-3.0-only
// Page text can contain a secret the agent never typed (a vault-filled password, a saved card). Besides hiding sensitive FIELD
// values at the source (cdp/field-redact.ts), the runtime can register a scrubber (ContentGuard.scrub: registered secrets,
// capture-withhold registry) that every tool applies to page-derived text BEFORE matching or paging it. Scrubbing only the output
// would still leave grep as a search oracle ("does any line match ^4111"), so grep scrubs its haystack first.

import type { BrowserHost } from '../contracts'

export type TextScrubber = (text: string) => string

const scrubbers = new WeakMap<BrowserHost, TextScrubber>()

/** Install (or clear, with undefined) the scrubber applied to everything the tools read from pages on this host. */
export function setTextScrubber(host: BrowserHost, scrub: TextScrubber | undefined): void {
  if (scrub) scrubbers.set(host, scrub)
  else scrubbers.delete(host)
}

const filledProbes = new WeakMap<BrowserHost, () => boolean>()

/** VAULT2: tells the tools whether the vault has typed something that must stay hidden (so a picture is only checked against the page text when it matters). */
export function setFilledValuesProbe(host: BrowserHost, probe: (() => boolean) | undefined): void {
  if (probe) filledProbes.set(host, probe)
  else filledProbes.delete(host)
}

// Everything a picture of the page can show as text: the title, the text, every box's value, and the words a page puts in alt / title / aria-label / placeholder.
const PAGE_TEXT_JS = `(function(){var out=[document.title||''];try{var w=document.createTreeWalker(document.documentElement,NodeFilter.SHOW_ELEMENT);var n,c=0;while((n=w.nextNode())&&c++<20000){var t=n.tagName;if(t==='INPUT'||t==='TEXTAREA'||t==='SELECT'){out.push(n.value||'')}['alt','title','aria-label','placeholder','value'].forEach(function(a){var v=n.getAttribute&&n.getAttribute(a);if(v)out.push(v)})}}catch(e){}out.push(document.body?document.body.innerText:'');return out.join('\n').slice(0,400000)})()`

/**
 * VAULT2: true when this page is SHOWING a value the vault typed anywhere (a hostile page copies it into its text, a tooltip, a second box, ...). A picture of such a page
 * must not go to the model or into the replay: the field blanking cannot know where the copy is. A page that cannot be read counts as showing (fail closed). False at once,
 * with no page read, while the vault has typed nothing.
 */
export function hasFilledValues(host: BrowserHost): boolean {
  const has = filledProbes.get(host)
  try {
    return !!has && has()
  } catch {
    return true
  }
}

export async function pageShowsFilledValue(host: BrowserHost, page: { api: { Runtime: { evaluate(args: { expression: string; returnByValue?: boolean }): Promise<{ result?: { value?: unknown }; exceptionDetails?: unknown }> } } }): Promise<boolean> {
  const has = filledProbes.get(host)
  if (!has || !has()) return false
  try {
    const result = await page.api.Runtime.evaluate({ expression: PAGE_TEXT_JS, returnByValue: true })
    if (result.exceptionDetails) return true
    const text = String(result.result?.value ?? '')
    return scrubFor(host, text) !== text
  } catch {
    return true
  }
}

/** True when a scrubber is registered for this host (callers that would otherwise be a match oracle use it to decide whether to re-check). */
export function hasTextScrubber(host: BrowserHost): boolean {
  return scrubbers.has(host)
}

/** Scrubs `text` with the host's registered scrubber; a scrubber that throws hides the whole text (fail closed). */
export function scrubFor(host: BrowserHost, text: string): string {
  const scrub = scrubbers.get(host)
  if (!scrub || !text) return text
  try {
    return scrub(text)
  } catch {
    return '[hidden: the content could not be checked for secrets]'
  }
}
