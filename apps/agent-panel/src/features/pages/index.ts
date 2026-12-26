// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 §26 "One Acira tab" (B6): Acira's own pages in the thread. Stable exports, feature-detected by run/pagesFeature.ts (keep the names):
//   PageSheet: the page a live run acts on, as a chip of the message box and its sheet (picture, site; watch beside, take over, keep as tab, rules, helpers, everything it did)
//   PagesUsed {runId}     "Pages Acira used" under a finished run (Switch to / Reopen / Keep as tab; Close Acira's pages)
//   openPage(tabId)       "Open the page" of a sign-in, 2FA or CAPTCHA step: beside the chat, focused (selected outright in a narrow window)
export { PageButton, PageSheet, useCanTakeOver, useWorkPage } from './PageSheet'
export { PagesUsed } from './PagesUsed'
export { openPage, installPagesHint } from './pagesApi'
