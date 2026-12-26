// SPDX-License-Identifier: AGPL-3.0-only
// PAY1: the page's total, read NOW, as one of three facts (policy/amount.ts AmountFact): read (value + currency), unreadable, ambiguous.
//
// This is the ONE reading that the purchase question shows, the cap rule compares and the re-check before the click compares again. It never uses the agent's cached snapshot (the old reader
// took the text of the last snapshot, so a total that changed while the question was open still read as the old one and the approval looked unchanged). Order of sources:
//   1. the page's own prices, joined by structure in the page (cdp/price-read.ts): a price in pieces is one price, a picture or pieces that do not join are `unreadable`, never a number;
//   2. only where the page has no priced line with a total label in its DOM (or the page could not be evaluated): the page's plain text, read just now, and any text the caller read through its own gate.
// A reading that is unreadable for a PICTURE or for PIECES is final: no other text may replace it with a number. The person's own words and Acira's overlay are taken out of every text first.
import type { ActionFacts, PageEvidence } from '../contracts'
import { type AmountFact, readAmountFact } from '../policy/amount'
import { readPriceRows } from './price-read'

export interface LiveAmountInput {
  /** Runs a JavaScript expression in the page and returns its value (CDP Runtime.evaluate with returnByValue); absent or failing = the page could not be read. */
  evaluate?: (expression: string) => Promise<unknown>
  facts: ActionFacts
  /** The person's own messages (an amount is the page's, never theirs). */
  mine: readonly string[]
  /** Takes the person's words and Acira's own overlay out of a page text. */
  pageOnly: (text: string) => string
  /** Takes registered secrets out of a page text. */
  scrub: (text: string) => string
  /** Page text the caller read through its own gate, just now. */
  readText?: string
  /** Evidence a host or a test supplies for the control (never the cache of the last snapshot). */
  evidence?: PageEvidence
}

export async function liveAmountFact(i: LiveAmountInput): Promise<AmountFact> {
  let rows: string[] | undefined
  let body: string | undefined
  if (i.evaluate) {
    try {
      rows = await readPriceRows(i.evaluate)
      const v = await i.evaluate('document.body ? document.body.innerText.slice(0, 200000) : ""').catch(() => undefined)
      body = typeof v === 'string' ? v : undefined
    } catch {
      rows = undefined
    }
  }
  if (rows) {
    const fact = readAmountFact({ facts: i.facts, texts: rows.map(i.pageOnly), ownTexts: i.mine })
    if (fact.state !== 'unreadable' || fact.reason !== 'none_found') return fact
  }
  const texts = [body, i.readText].filter((t): t is string => typeof t === 'string' && t.length > 0).map((t) => i.pageOnly(i.scrub(t)))
  const evidence = i.evidence ? { ...i.evidence, axSlice: i.pageOnly(i.evidence.axSlice), visibleText: i.pageOnly(i.evidence.visibleText) } : undefined
  return readAmountFact({ facts: i.facts, ...(evidence ? { evidence } : {}), texts, ownTexts: i.mine })
}
