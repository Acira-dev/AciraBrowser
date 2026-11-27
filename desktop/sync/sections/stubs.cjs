'use strict';
// Launch plan, sync: the sections that are NOT built in this round. Each is a documented stub that answers "not available": the service lists it honestly and never reads, uploads or applies it.
//   (favorites and customize were stubs until round 4 (S2): they are real adapters now, sections/renderer-sections.cjs, reaching the interface's own storage through the renderer bridge; they answer "not available" while
//   their own constants (sync-config.cjs) are false)
//   identity    the profile's anonymous key, Insider certificate and recognition (plan 5.6: adopting an identity on sign-in needs the person's choice screen)
//   history, history-removed   visits (one package per computer per day) and what was deleted, so it is deleted everywhere
//   (tabs, likewise: round 4 (S2), sections/tabs.cjs, "not available" while TABS_SYNC_ENABLED is false)
//   signins     the "Sign back in" list
//   passwords   saved passwords: opens only under the three conditions of the plan's Part 0 and its own security text
const STUBS = Object.freeze({
  identity: { title: 'Points, rank and card', reason: 'not built in this round (needs the choice screen of plan 5.6)' },
  history: { title: 'History', reason: 'not built in this round' },
  'history-removed': { title: 'Deleted history', reason: 'not built in this round' },
  signins: { title: 'Sign back in list', reason: 'not built in this round' },
  passwords: { title: 'Passwords', reason: 'not built in this round (its own security conditions)' },
});

function createStubSections() {
  return Object.entries(STUBS).map(([section, { title, reason }]) => {
    const unavailable = async () => { throw Object.assign(new Error(`${section}: not available`), { code: 'not-available' }); };
    return { section, title, available: false, reason, quiet: true, applied: 'background', mode: 'merge', limit: 0, read: unavailable, apply: unavailable };
  });
}

module.exports = { createStubSections, STUBS };
