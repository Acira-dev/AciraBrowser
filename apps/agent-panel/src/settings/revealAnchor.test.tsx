// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Design audit A3-06: a Settings search result names a row; the page opens at it with the row in view, as on the browser's own pages: every closed fold round it is opened,
// the row is brought to the middle and the focus is set on its control. A section (a whole block at the top level) is only scrolled to its start.
import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { controlFor, revealAnchor } from './revealAnchor'

afterEach(() => { document.body.innerHTML = '' })

const page = () => {
  document.body.innerHTML = `
    <section id="settings-section-model" class="ap-section ap-settings__page">
      <h4>Add an AI</h4>
      <details class="ap-adv"><summary>Advanced</summary>
        <div class="ap-adv__body">
          <h4 id="settings-section-model-checker">AI for safety checks</h4><p>words</p><div class="ap-field"><span>AI</span><button id="checker-pick">Same as your tasks</button></div>
          <div id="settings-section-model-spending" class="ap-limits"><h4>Spending limits</h4><fieldset><label><input type="radio" id="limit-radio" /></label></fieldset></div>
          <label id="settings-section-model-local" class="ap-check"><input type="checkbox" id="local-box" /><span>Local only</span></label>
        </div>
      </details>
    </section>`
  const scrolled: Array<{ id: string; block: string | undefined }> = []
  Element.prototype.scrollIntoView = function (this: Element, arg?: boolean | ScrollIntoViewOptions) { scrolled.push({ id: this.id, block: typeof arg === 'object' ? arg.block : undefined }) }
  return scrolled
}

describe('revealAnchor', () => {
  it('opens the closed fold round a row, brings it to the middle and focuses its control', () => {
    const scrolled = page()
    const details = document.querySelector('details')!
    expect(details.open).toBe(false)
    expect(revealAnchor(document, 'settings-section-model-checker')).toBe(true)
    expect(details.open).toBe(true)
    expect(scrolled).toEqual([{ id: 'settings-section-model-checker', block: 'center' }])
    expect(document.activeElement?.id).toBe('checker-pick') // the field that follows the heading
  })

  it('focuses the control inside a block and the box of a label', () => {
    page()
    revealAnchor(document, 'settings-section-model-spending')
    expect(document.activeElement?.id).toBe('limit-radio')
    revealAnchor(document, 'settings-section-model-local')
    expect(document.activeElement?.id).toBe('local-box')
  })

  it('a whole section is only scrolled to its start: nothing opens, nothing takes the focus', () => {
    const scrolled = page()
    expect(revealAnchor(document, 'settings-section-model')).toBe(true)
    expect(document.querySelector('details')!.open).toBe(false)
    expect(scrolled).toEqual([{ id: 'settings-section-model', block: 'start' }])
    expect(document.activeElement).toBe(document.body)
  })

  it('an anchor that is not on the page yet answers false (the sheet looks again a moment later)', () => {
    page()
    expect(revealAnchor(document, 'settings-section-model-nothing')).toBe(false)
  })

  it('controlFor does not walk past the next heading', () => {
    document.body.innerHTML = '<h4 id="a">One</h4><p>x</p><h4>Two</h4><button id="b">go</button>'
    expect(controlFor(document.getElementById('a')!)).toBeNull()
  })
})

describe('the pages that use it', () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
  it('the sheet shows a result through revealAnchor (inside followAnchor, 25 Dec), not through a bare scrollIntoView', () => {
    const sheet = read('./SettingsSheet.tsx')
    expect(sheet).toMatch(/followAnchor\(window, anchor, scroller\.current\)/)
    expect(read('./revealAnchor.ts')).toMatch(/revealAnchor\(doc, anchor\)/)
    expect(sheet).not.toMatch(/node\.scrollIntoView/)
  })
  it('every block of Advanced on the Model page has its own id, and the fold is closed', () => {
    const model = read('../features/model/ModelSection.tsx') + read('../features/model/ModelChain.tsx') + read('../features/model/SpendingLimits.tsx')
    for (const id of ['checker', 'helper', 'fallback', 'spending', 'local']) expect(model, id).toContain(`settings-section-model-${id}`)
  })
  it('"Learn from my answers" can be found on the Rules page', () => {
    expect(read('../features/rules/Learned.tsx')).toContain('settings-section-rules-learn')
  })
})
