// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The panel's ground in the look (10 Dec, the team's pick A): the theme's frame light reaches the panel as one checked line, never reaches the
// colour function, and is handed to the ground with the frame's own colour; the pictures an older chrome sent (room, window) are dropped.
import { describe, expect, it } from 'vitest'
import { applyAppearance, groundLook, lookOf, onGroundLook } from '../tokens'

const LINE = 'w240;l0.28,475066,0.04;l0.46,5e6973,0.04;l0.7,b8d1c5,0.28;l0.82,70808c,0.12;s0.04,0.4,0.52;ca7b1cc,050608'
describe('the frame light in the look', () => {
  it('keeps a line of plain numbers and colours, and drops anything else', () => {
    expect(lookOf({ light: LINE }).light).toBe(LINE)
    for (const bad of ['W240', 'w240;l0.2,"x"', 'url(x)', 'w240 ', LINE + ';' + 'l0.5,ffffff,0.1;'.repeat(20)]) expect(lookOf({ light: bad }).light).toBeUndefined()
  })
  it('drops the room and window pictures an older chrome sent', () => {
    const old = lookOf({ room: 'data:image/webp;base64,UklGR', window: 'data:image/webp;base64,UklGR' } as never) as Record<string, unknown>
    expect(old.room).toBeUndefined(); expect(old.window).toBeUndefined()
  })
  it('hands the ground the line, the look and the frame\'s own colour, and says so each time', () => {
    const root = document.createElement('div'); document.body.appendChild(root)
    let told = 0; const off = onGroundLook(() => { told++ })
    applyAppearance(true, { light: LINE }, root)
    const g = groundLook()
    expect(g.light).toBe(LINE); expect(g.dark).toBe(true)
    expect(g.base).toMatch(/^#[0-9a-f]{6}$/)
    expect(root.style.getPropertyValue('--sidebar-rgb').trim().split(' ').map(n => Number(n).toString(16).padStart(2, '0')).join('')).toBe(g.base.slice(1))
    applyAppearance(true, {}, root)
    expect(groundLook().light).toBe('')
    expect(told).toBe(2); off()
    expect(document.documentElement.dataset.room).toBeUndefined(); expect(document.documentElement.dataset.window).toBeUndefined()
  })
  it('a theme on Glass lets the window\'s surface through; on Matte, as it is picked, it keeps its own ground (build 36)', () => {
    const root = document.createElement('div'); document.body.appendChild(root)
    const theme = { colorPreset: 'Own', browserTint: '#270869', template: 'neon-coast', light: LINE }
    applyAppearance(true, { ...theme, frameMaterial: 'matte' } as never, root)
    expect(groundLook().light).toBe(LINE)
    applyAppearance(true, { ...theme, frameMaterial: 'glass' } as never, root)
    expect(groundLook().light).toBe('')
  })
  // Neon Coast in Light as the chrome sends it (its day frame's tint): a dark navy frame round a light page
  const DAY_NEON = { colorPreset: 'Neutral', accentColor: '#f556c6', browserTint: '#2b457d', glassOpacity: 64, frameMaterial: 'glass', template: 'neon-coast', light: 'l0.32,565d7b,0.07;l0.56,655971,0.07;l0.68,8f6d64,0.2;l0.78,271f24,0.04;s0.04,0,0;cffffff,1f3157;b1;t36' } as never // as the chrome sent it in the rig (acira:agentic-look)
  it('beside a page, with a theme whose frame is dark round a light page, the pane wears the frame\'s look: light words on the dark frame (SIDECHAT-THEME)', () => {
    const root = document.createElement('div'); document.body.appendChild(root)
    document.documentElement.dataset.surface = 'side'
    applyAppearance(false, DAY_NEON, root)
    expect(root.dataset.chrome).toBe('dark')
    expect(root.dataset.theme).toBe('dark')
    expect(groundLook().dark).toBe(true)
    document.documentElement.dataset.surface = 'page'
    applyAppearance(false, DAY_NEON, root)
    expect(root.dataset.theme, 'full screen keeps the window\'s look').toBe('light')
    delete document.documentElement.dataset.surface
  })
})
