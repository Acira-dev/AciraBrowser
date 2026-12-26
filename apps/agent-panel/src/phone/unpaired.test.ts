// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// POLISH: the phone page's unpaired state says what to do ONCE. The bar names the state in a word, the sentence below it says how to pair, and a failed pairing adds only its own reason.
import { beforeEach, describe, expect, it, vi } from 'vitest'

beforeEach(() => { vi.resetModules(); localStorage.clear(); document.body.innerHTML = '<div id="app"></div>'; location.hash = '' })

const sentences = (): string[] => [...document.querySelectorAll('#app > *')].map(n => (n.textContent ?? '').trim()).filter(Boolean)

describe('phone page, not paired', () => {
  it('no sentence appears twice, and the page still says how to pair', async () => {
    await import('../../phone/main')
    await new Promise(r => setTimeout(r, 0))
    const texts = sentences()
    expect(texts.join(' ')).toContain('In Acira on your PC open Settings, then Phone, and scan the QR code.')
    expect(new Set(texts).size).toBe(texts.length)
    expect(document.querySelector('.status')!.textContent).toBe('Not paired')
    expect(document.body.textContent!.match(/is not paired/g) ?? []).toHaveLength(1)
  })
  it('a pairing that did not work: its reason is one short line, not a third copy of the instruction', async () => {
    location.hash = '#bad-fragment'
    await import('../../phone/main')
    await new Promise(r => setTimeout(r, 50))
    const text = document.body.textContent ?? ''
    expect(text.match(/is not paired/g) ?? []).toHaveLength(1)
    expect(text.match(/QR code/g)?.length ?? 0).toBeLessThanOrEqual(2)
    expect(text).not.toContain('Show a new one in Acira')
  })
})
