// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The full chat and the agent's own pages lie on the browser's page ground: in every look they say so on their root and wear the pages' one quiet ink (`--page-quiet`, @browser/ui/pageInk.ts, worked out for the look
// that is on). Beside a page the pane stands on the window's frame and keeps its own inks. (It began as CLEAR DARK, 24 Dec, for the clear dark ground alone; every ink on every ground: tests/readable-every-look.test.ts.)
import { afterEach, describe, expect, it } from 'vitest'
import { defaultAppearancePalette, palettePreference } from '@browser/runtime/appearancePalettes'
import { themeTokens } from '@browser/ui/theme'
import { applyAppearance, onOwnPage, surfaceChanged, type AppearanceSettings } from './tokens'

const PLAIN: AppearanceSettings = { colorPreset: 'Porcelain', browserTint: '#f8fbff', glassOpacity: 64, frameMaterial: 'glass', colourSource: 'off' }
const OWN: AppearanceSettings = { ...PLAIN, colorPreset: 'Own', browserTint: '#6a4cff', colourSource: 'own' }
afterEach(() => { delete document.documentElement.dataset.surface })

describe('the views that stand on the browser\'s page ground', () => {
  it('are the full chat and the agent\'s own pages, never the pane beside a page', () => {
    expect(onOwnPage('page')).toBe(true)
    expect(onOwnPage('settings')).toBe(true)
    expect(onOwnPage('side')).toBe(false)
    expect(onOwnPage(undefined)).toBe(false)
  })
  it('the root carries it in every look, and lets it go when the view moves beside a page', () => {
    const root = document.createElement('div'); root.id = 'root'; document.body.appendChild(root)
    const html = document.documentElement
    for (const dark of [true, false]) for (const look of [PLAIN, OWN, { ...PLAIN, frameMaterial: 'matte' }, { ...PLAIN, reducedTransparency: true }] as AppearanceSettings[]) {
      html.dataset.surface = 'page'; applyAppearance(dark, look); expect(root.hasAttribute('data-own-page')).toBe(true)
      html.dataset.surface = 'side'; surfaceChanged(); expect(root.hasAttribute('data-own-page')).toBe(false)
      html.dataset.surface = 'settings'; surfaceChanged(); expect(root.hasAttribute('data-own-page')).toBe(true)
    }
    root.remove()
  })
  it('the ink is the browser\'s own for the same look, written on the root', () => {
    const root = document.createElement('div'); root.id = 'root'; document.body.appendChild(root)
    document.documentElement.dataset.surface = 'page'
    for (const dark of [true, false]) for (const look of [PLAIN, OWN]) {
      applyAppearance(dark, look)
      const own = themeTokens({ ...palettePreference(defaultAppearancePalette), ...look, interfaceScale: 100, reducedTransparency: false } as Parameters<typeof themeTokens>[0], dark)
      for (const key of ['--page-quiet', '--page-danger', '--page-warning', '--page-success', '--page-link']) { expect(own[key]).toMatch(/^#[0-9a-f]{6}$/); expect(root.style.getPropertyValue(key)).toBe(own[key]) }
    }
    root.remove()
  })
})
