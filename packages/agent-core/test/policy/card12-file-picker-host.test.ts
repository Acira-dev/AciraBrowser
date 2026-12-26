// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD12 fault D (real run own16, ws-cross-sheet-to-doc): the person named their own Google Sheet and Google Doc by title; the model found the files on drive.google.com, which was `scope.not_in_plan`
// and then a quarantine question (new_origin_egress). Cause: policy/intent.ts `sitesIn` read "Google Sheet / Google Doc" as docs.google.com only (KNOWN_SITES: product words -> the app host) and the
// plan card is built from those sites, so Google's file host was on no card (the CARD11 plan_sites question is for the MODEL's proposal of public reference sites and never saw a Google file). Fix at the right
// place: an existing Google file named by its title ("my Google Sheet "X"") adds the exact file host to the sites of the task, so the plan card shows it before Run and the person agrees once.
// The person's own words only; a new file, an unnamed file, a look-alike and page text add nothing.
import { describe, expect, it } from 'vitest'
import { taskIntent } from '../../src/policy/intent'

// (the suite text is 403 characters: over policy/intent.ts PASTE_CHARS = 400 a one-line message is read as a paste and names no site at all; see CARD.md CARD12. This test uses the same words, shortened.)
const REAL =
  'Go to sheets.google.com (I am already signed in in this browser; do not use any connector), open my Google Sheet "Expense sheet (test)", read the total of the expenses and the largest single expense, then open my Google Doc "Vendor comparison (test) v2" at docs.google.com and add a 3-line summary at the end: the total, the largest expense and its item, the number of expense rows.'
const sites = (msg: string) => taskIntent(msg, {}).sites

describe('CARD12 D: the file host of a named existing Google file is on the plan card', () => {
  it('the real task: Drive joins sheets.google.com and docs.google.com (exact hosts)', () => {
    const s = sites(REAL)
    expect(s).toEqual(expect.arrayContaining(['https://drive.google.com', 'https://docs.google.com', 'https://sheets.google.com']))
    expect(s.filter((x) => /google\.com$/.test(x)).sort()).toEqual(['https://docs.google.com', 'https://drive.google.com', 'https://sheets.google.com'])
  })
  it('one existing file named by its title, in the common phrasings', () => {
    for (const msg of ['Open my Google Doc "Meeting notes" and add a line at the end', 'Read the total in the Google Sheet called "Budget 2026"', 'Add a row to our Google Spreadsheet named “Expenses”', 'Edit my Google Slides "Pitch v2" and fix the title']) {
      expect(sites(msg), msg).toContain('https://drive.google.com')
    }
  })
  describe('NEG: what is not an existing file the person named', () => {
    it('a NEW file (create ... called X), an unnamed file, or a product word without a title adds nothing', () => {
      expect(sites('Create a new Google Doc called "Vendor comparison (test)" with the heading "Vendor comparison"')).not.toContain('https://drive.google.com')
      expect(sites('Put the result in a new Google Sheet called "Chair prices (test)"')).not.toContain('https://drive.google.com')
      expect(sites('Open my Google Doc about the budget and add a line')).not.toContain('https://drive.google.com')
      expect(sites('What is a Google Sheet?')).not.toContain('https://drive.google.com')
    })
    it('a look-alike product, another company\'s file or a quote that is not after the product word adds nothing; only the EXACT host is ever added', () => {
      expect(sites('Open my Google Sheetz "Budget"')).not.toContain('https://drive.google.com')
      expect(sites('Open my Microsoft Excel "Budget" file')).not.toContain('https://drive.google.com')
      expect(sites('Open my Google Doc and write "Budget" in it')).not.toContain('https://drive.google.com')
      const s = sites('Open my Google Doc "Meeting notes"')
      expect(s.every((x) => !/(\*|\.google\.com\.|evil)/.test(x))).toBe(true)
      expect(s).not.toContain('https://google.com')
      expect(s).not.toContain('https://script.google.com')
      expect(s).not.toContain('https://mail.google.com')
    })
  })
})
