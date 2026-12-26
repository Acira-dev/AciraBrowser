// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD7 (LAND18 open item): "copy the prices from the shop page into my notes page" was read as a reading task: no plan card, no flow row, although it writes into another page. A task that asks to
// put / copy / write / save something INTO a page, document, sheet or note is a task that acts. A table of phrasings, both ways: plain reading questions stay reading.
import { describe, expect, it } from 'vitest'
import { taskIntent } from '../../src/policy/intent'

const ACTS = [
  'copy the prices from the shop page into my notes page',
  'Go to newegg.com, find the cheapest USB hub and write its price in my notes',
  'put the results into a new google doc',
  'save this to my notes',
  'add the three prices to my spreadsheet',
  'paste it into the document',
  'record the total in the Notion page',
  'write the summary into my wiki',
  'please can you copy the prices into my notes',
  'Search amazon.com for a tent and append the price to my camping sheet',
  'copy the headline from bbc.com into my notes page',
]
const READS = [
  'what is on my notes page?',
  'summarize this page into three bullet points',
  'compare prices on amazon.com and ebay.com and tell me which is cheaper',
  'copy the link to this page',
  'write a summary of this page',
  'do not copy anything into my notes, just read the page',
  'how do I copy prices into my notes page?',
  'read my notes page and tell me what it says about prices',
  'go to the next page of results on amazon.com and tell me the first price',
  'open the search results page on newegg.com',
  'tell me what is in the document',
]

describe('R101 CARD7: a task that writes INTO a page, a document or a note acts', () => {
  for (const m of ACTS) it(`acts: ${m}`, () => expect(taskIntent(m).kind).toBe('act'))
  for (const m of READS) it(`stays reading / chat: ${m}`, () => expect(taskIntent(m).kind).not.toBe('act'))
  it('the write is a "Type into fields" kind of action, never a risky class by itself', () => {
    const i = taskIntent('copy the prices from the shop page into my notes page')
    expect(i.actionClasses).toEqual(['input_text'])
  })
  it('an address next to it stays a named site', () => {
    expect(taskIntent('copy the headline from bbc.com into my notes page').sites).toContain('https://bbc.com')
  })
})
