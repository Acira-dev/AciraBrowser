// SPDX-License-Identifier: AGPL-3.0-only
// Vitest setup: jest-dom matchers and DOM cleanup (component tests opt into jsdom with `// @vitest-environment jsdom`).
import { afterEach, vi } from 'vitest'

// A control that changes what Acira may do (Apply, Save, Allow) acts only on a real input event (ui/trusted.ts). Tests drive controls with synthetic events (isTrusted is false for every one of
// them), so the check is answered "yes" here for every test file; ui/trustedInput.test.tsx un-mocks it to prove the controls ignore a synthetic event.
vi.mock('./ui/trusted', () => ({ realInput: () => true }))

if (typeof document !== 'undefined') {
  await import('@testing-library/jest-dom/vitest')
  const { cleanup } = await import('@testing-library/react')
  afterEach(() => cleanup())
  // PENCIL2: the plan card's pencil edit is kept per run (permissions/titleEdit.ts); a test's run ids are reused by the next test, so nothing of one test's edit may be left for it
  const { resetTitleEditsForTests } = await import('./permissions/titleEdit')
  afterEach(() => resetTitleEditsForTests())
  // The browser's DotMatrix (imported via @browser) paints a canvas and watches visibility; jsdom has neither.
  const g = globalThis as unknown as { IntersectionObserver?: unknown }
  if (!g.IntersectionObserver) g.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } }
  // ...nor ResizeObserver (the browser's ScrollRegion, which the Connect component's provider list uses).
  const r = globalThis as unknown as { ResizeObserver?: unknown }
  if (!r.ResizeObserver) r.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  // ...nor matchMedia, which the browser's line-icon player and motion helpers read.
  if (typeof window.matchMedia !== 'function') window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false })) as never
  // ...nor Element.animate (the line icons' press/hover/morph player).
  if (typeof Element !== 'undefined' && typeof Element.prototype.animate !== 'function') Element.prototype.animate = (() => ({ finished: Promise.resolve(), cancel() {}, finish() {}, pause() {}, play() {}, onfinish: null, addEventListener() {}, removeEventListener() {} })) as never
  if (typeof HTMLCanvasElement !== 'undefined') HTMLCanvasElement.prototype.getContext = (() => null) as never
}
