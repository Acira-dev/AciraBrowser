// SPDX-License-Identifier: AGPL-3.0-only
// The panel's colours, finish and motion come from the browser's own theme function (80-design-system.md §15.4): the
// shell pushes the browser's appearance *settings* and the panel runs `themeTokens()` with them, exactly like the
// browser's chrome does, so the panel follows Porcelain/Burgundy/..., light/dark, high contrast and Reduce transparency.
// Nothing here re-types a colour.
import { defaultAppearancePalette, palettePreference } from '@browser/runtime/appearancePalettes'
import { installDesignVariables as installBrowserDesign } from '@browser/ui/designSystem'
import { classScale, motionPaceOf, type SpeedName } from '@browser/ui/motionTokens'
import { themeTokens } from '@browser/ui/theme'
import { frameMaterialOf } from '@browser/runtime/ownColours'
import { groundSource } from '@browser/features/settings/look/groundSource'
import { heldInks, paneBacks, type Back } from '@browser/ui/paneInk'
import { applyPanelLanguage } from './tr'

export type Appearance = 'light' | 'dark'

/** What the shell sends (desktop/agent/panel.cjs `appearanceSettings()`); every field is optional (older shells, tests). */
export interface AppearanceSettings {
  colorPreset?: string; accentColor?: string; browserTint?: string; glassOpacity?: number; systemAccent?: string
  surfaceColor?: string; sidebarColor?: string; toolbarColor?: string; tabColor?: string; frameTint?: string
  windowFinish?: string; interfaceScale?: number; reducedTransparency?: boolean; highContrast?: boolean
  reducedMotion?: boolean; animationSpeed?: 'premium' | 'fast'; activeBorder?: string
  /** The browser's Settings > Languages choice ('system' or a code): the panel speaks it (ui/tr.ts). */
  language?: string
  /** The theme's frame light (src/ui/agentRoom.ts frameLightLine): the lamps that light the window's frame, for the panel's own ground (ui/ground; 10 Dec,
   *  in place of the room and window pictures). Absent with no theme. */
  light?: string
  /** The frame's material when it wears an own colour ('glass' | 'matte' | 'glossy') and the theme pack it wears ('' = none): the panel's glass follows them (glassOf). */
  frameMaterial?: string; template?: string
  /** The own colours after the first (the frame's gradient): the cover of the side pane is the frame's own field (ui/ground/PaneCover.tsx). */
  frameGradient?: string[]; frameAngle?: number; sidebarSide?: string
  /** Settings > Appearance > Colors: 'off' | 'picture' | 'own' (with a theme on, Off still shows plain glass). */
  colourSource?: string
}
/** Is the panel glass? 22 Dec 2026 (the founder: "why isnt it glassy in the app"): in EVERY look (Glass, Matte, Glossy, a theme pack, the person's own colours) the box, its cards and the top-line menus are frosted glass,
 *  tinted with the look's own colour (features/agent-ui/parts.css, the glass tokens). Solid only when the system or the browser asks for less transparency or more contrast (reducedTransparency carries both). */
export function glassOf(s: AppearanceSettings): boolean {
  return !s.reducedTransparency && !s.highContrast
}

/** Does this view stand on the browser's own page ground? The full chat and the agent's own pages lie see-through over PageGround (@browser/features/settings/look), so their quiet words wear the pages' one quiet ink
 *  (`--page-quiet`, @browser/ui/pageInk.ts), which themeTokens() works out here from the same settings as in the browser. Beside a page the pane stands on the window's frame and keeps its own inks. */
export function onOwnPage(surface: string | undefined): boolean {
  return surface === 'page' || surface === 'settings'
}

const motionScales: Record<SpeedName, number> = { premium: 1.7, fast: .6, off: 0 }
let current: { dark: boolean; settings: AppearanceSettings } = { dark: false, settings: {} }
let surfaceColor: string | undefined

const HEX6 = /^#[0-9a-f]{6}$/i
/**
 * 98 contract `look` (WP1): the chrome pushes its EFFECTIVE appearance (the appearance settings plus `systemAccent`, `frameTint` and
 * `windowFinish`), so the panel's tokens are the chrome's own. Main whitelists them; the panel checks the shapes again and drops anything
 * else, so a value it does not understand can never reach themeTokens(). An older shell simply sends none of the three.
 */
export function lookOf(settings: AppearanceSettings): AppearanceSettings {
  const out: AppearanceSettings = { ...settings }
  if (out.systemAccent !== undefined && !HEX6.test(String(out.systemAccent))) delete out.systemAccent
  if (out.frameTint !== undefined && !HEX6.test(String(out.frameTint))) delete out.frameTint
  if (out.windowFinish !== undefined && out.windowFinish !== 'private' && out.windowFinish !== 'tor') delete out.windowFinish
  // the pictures an older chrome sent for the ground (room, window) are no longer drawn: never into the tokens either
  delete (out as Record<string, unknown>).room; delete (out as Record<string, unknown>).window
  if (out.light !== undefined && !(typeof out.light === 'string' && out.light.length <= 300 && /^[a-z0-9.,;]+$/.test(out.light))) delete out.light
  return out
}

/** A CSS colour as `#rrggbb` when it is an opaque hex or rgb() colour, else undefined. */
export function hexOf(value: string | undefined): string | undefined {
  const v = (value ?? '').trim().toLowerCase()
  if (HEX6.test(v)) return v
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v)
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`
  const rgb = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*(?:[,/]\s*(1|1\.0+|100%)\s*)?\)$/.exec(v)
  if (!rgb) return undefined
  const parts = rgb.slice(1, 4).map(Number)
  if (parts.some(n => n > 255)) return undefined
  return `#${parts.map(n => n.toString(16).padStart(2, '0')).join('')}`
}

/** 98 D15: the colour the side surface paints (`--surface` of the applied tokens) as `#rrggbb`, for the native view's background
 *  (`shell.expand {ground}`), so the window never shows a hard-coded colour around the panel while it loads or resizes. */
export function groundColor(): string | undefined {
  return surfaceColor
}

/** True when motion is off (Reduce motion or the speed setting): DotMatrix rests on its still frame. */
export function reducedMotion(): boolean {
  return Boolean(current.settings.reducedMotion) || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)
}

/** The tokens that name the window's frame: its colours are the frame's whatever look the pane wears on it. */
const FRAME_KEY = /^--(?:frame-|sidebar-rgb|chrome-(?:rgb|veil|tone)|ed-chrome$|surface-shell$)/
let applied: string[] = []
const toneOf = (colors: Record<string, string | undefined>, dark: boolean): 'dark' | 'light' => (colors['--surface-tone'] === 'dark' || (colors['--surface-tone'] == null && dark) ? 'dark' : 'light')
/** The surface changed (beside a page, full screen): the look is worked out again for what the panel stands on now. */
export function surfaceChanged(): void { applyAppearance(current.dark, current.settings as AppearanceSettings) }
/** Applies the browser's tokens to the panel root (`.app.style-acira`) and the document. */
export function applyAppearance(dark: boolean, raw: AppearanceSettings = current.settings, root: HTMLElement = panelRoot()): void {
  const { light, ...settings } = lookOf(raw) // the theme's light never reaches themeTokens()
  current = { dark, settings: { ...settings, ...(light ? { light } : {}) } }
  if (typeof settings.language === 'string') applyPanelLanguage(settings.language)
  installBrowserDesign()
  const base = { ...palettePreference(defaultAppearancePalette), glassOpacity: 64, interfaceScale: 100, reducedTransparency: false }
  const s = { ...base, ...Object.fromEntries(Object.entries(settings).filter(([, v]) => v !== undefined && v !== '')) } as Parameters<typeof themeTokens>[0]
  const own = themeTokens(s, dark, Boolean(settings.highContrast))
  // beside a page the pane stands on the window's frame itself (ui/ground/PaneCover.tsx), so its words are the frame's: some finishes keep a dark frame round a light page, and the sidebar's words are light there. Then the pane wears the other
  // look whole (inks, box, menus); what names the frame stays the frame's. In full screen it stands on the page's canvas and keeps the window's look.
  // SIDECHAT-THEME (an earlier pass on try-34): a theme is no exception. Its frame can be dark round a light page too (Neon Coast's day frame), and the sidebar then reads in light words; the pane
  // flipped to the frame's look there as well, or it drew the light look's dark words on the dark frame (1.5:1)
  const flip = document.documentElement.dataset.surface === 'side' && !!own['--chrome-tone'] && own['--chrome-tone'] !== toneOf(own, dark)
  const worn = flip ? { ...themeTokens(s, !dark, Boolean(settings.highContrast)), ...Object.fromEntries(Object.entries(own).filter(([key]) => FRAME_KEY.test(key))) } : own
  // Beta 15, every word readable: beside a page its inks are held on the frame it stands on, moved only as far as this look needs (@browser/ui/paneInk.ts)
  const beside = document.documentElement.dataset.surface === 'side', look = flip ? (toneOf(own, dark) === 'dark' ? 'light' : 'dark') : toneOf(own, dark)
  // ... with a theme on the lamps' own light, once the ground has made it (heldOnLight)
  const lightKey = light && !(settings.template && settings.frameMaterial === 'glass') ? `${light}|${look}` : ''
  held = { worn, dark: look === 'dark', key: lightKey }
  const colors: typeof worn = beside ? { ...worn, ...heldInks(lightKey && lit.key === lightKey ? lit.backs : paneBacks(s, own, dark), worn, look === 'dark', !!lightKey && lit.key === lightKey) } : worn
  surfaceColor = hexOf(own['--surface-alt'] ?? own['--surface']) // R101 UI-10: the side pane's ground (ui/r101-shell.css --ap-pane), the colour main gives the native view before it paints
  const speed: SpeedName = settings.reducedMotion ? 'off' : settings.animationSpeed === 'fast' ? 'fast' : 'premium'
  for (const key of applied) if (!(key in colors)) root.style.removeProperty(key) // a frame's gradient goes with the look that had it
  applied = Object.keys(colors)
  for (const [key, value] of Object.entries(colors)) root.style.setProperty(key, value)
  root.style.setProperty('--motion-scale', String(motionScales[speed]))
  root.style.setProperty('--motion-s', String(motionScales[speed]))
  root.style.setProperty('--motion-e', String(classScale(speed, 'E')))
  root.style.setProperty('--motion-l', String(classScale(speed, 'L')))
  root.style.setProperty('--motion-pace', String(motionPaceOf(speed)))
  const tone = look
  root.classList.add('app', 'style-acira', 'au') // au: the agent's interface (@browser/features/agent-ui/parts.css) mixes its colours from the panel's own
  const glass = glassOf(settings)
  root.toggleAttribute('data-glass', glass)
  // REVIEW H11: the frame's material (Glass for every preset; Matte or Glossy only in the person's own colours; a theme pack is its own): where a picture lies behind a card on Glass the desktop must still read through it
  root.dataset.material = settings.template ? 'theme' : frameMaterialOf(settings as Parameters<typeof frameMaterialOf>[0])
  root.toggleAttribute('data-own-page', onOwnPage(document.documentElement.dataset.surface))
  root.classList.toggle('opaque-glass', Boolean(settings.reducedTransparency))
  // build 37: the same fact on html, where the ground's sheet reads it (ui/premium/ground.css): it was html:not(:has(.app.opaque-glass)), a :has() on the document itself
  document.documentElement.toggleAttribute('data-opaque-glass', Boolean(settings.reducedTransparency))
  root.dataset.theme = tone
  root.dataset.appearance = tone
  if (colors['--finish']) root.dataset.finish = colors['--finish']
  if (colors['--chrome-tone']) root.dataset.chrome = colors['--chrome-tone']
  root.dataset.reducedMotion = String(speed === 'off')
  root.style.setProperty('--frame-flip', settings.sidebarSide === 'right' ? '-1' : '1') // a direction of your own is mirrored the same way (ui/frameField.ts turnedDir)
  root.style.setProperty('--frame-dir', settings.sidebarSide === 'right' ? 'to bottom left' : 'to bottom right') // the frame's field runs from the sidebar's side (src/styles/own-colours.css)
  installActiveBorder(settings.activeBorder)
  root.dataset.motionSpeed = speed
  // The document carries the same tone so scrollbars, form controls and `:root` rules agree.
  document.documentElement.dataset.theme = tone
  document.documentElement.style.colorScheme = tone
  // the panel's ground (ui/ground): the theme's frame light, laid on the frame's own colour (the sidebar's paint, the same tokens), none with no theme
  const frame = /^(\d+) (\d+) (\d+)$/.exec(String(colors['--sidebar-rgb'] ?? colors['--chrome-rgb'] ?? '').trim())
  // build 36: a theme whose Material the person set to Glass: the page is then the window's see-through field, so the chat is too (PaneCover lets it through) instead of the
  // theme's own ground beside it (light: a pale blue chat by a pink page). As the theme is picked (Matte) the ground and the page already are one colour, and it stays
  ground = { light: settings.template && settings.frameMaterial === 'glass' ? '' : light ?? '', dark: tone === 'dark', base: frame ? `#${frame.slice(1, 4).map(n => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join('')}` : surfaceColor ?? '' }
  for (const listener of groundListeners) listener()
}

/** What the pane wears before anything is held, and the theme's light its inks were last held on. */
let held: { worn: Record<string, string | undefined>; dark: boolean; key: string } = { worn: {}, dark: true, key: '' }
let lit: { key: string; backs: Back[] } = { key: '', backs: [] }
/** The ground has made a theme's light (ui/ground/Ground.tsx): the inks are held on what it really shows, where the lamps are brightest too. The ground itself is never changed. */
export function heldOnLight(backs: Back[], root: HTMLElement = panelRoot()): void {
  if (!held.key || !backs.length || document.documentElement.dataset.surface !== 'side') return
  lit = { key: held.key, backs }
  const colors: Record<string, string | undefined> = { ...held.worn, ...heldInks(backs, held.worn, held.dark, true) }
  for (const key of applied) if (!(key in colors)) root.style.removeProperty(key)
  applied = Object.keys(colors)
  for (const [key, value] of Object.entries(colors)) if (root.style.getPropertyValue(key) !== value) root.style.setProperty(key, value ?? '')
}

/** The panel's ground (ui/ground/Ground.tsx): the theme's frame light as the chrome sends it, the look, and the frame's colour it is laid on. */
let ground = { light: '', dark: true, base: '' }
const groundListeners = new Set<() => void>()
export function groundLook(): { light: string; dark: boolean; base: string } { return ground }
export function onGroundLook(listener: () => void): () => void { groundListeners.add(listener); return () => { groundListeners.delete(listener) } }

const ACTIVE_BORDERS = ['divider-fade', 'lit-edge', 'hairline', 'inner-light', 'plain']
let modalityWatched = false
/** 100 §3.1: the browser's active border is chosen on <html data-active-border> (default Divider fade) and reads <html data-input-modality>,
 *  as B/ui/activeBorder.ts sets them in the browser: the composer's field has no focus line of its own, this ring is its focus. */
function installActiveBorder(chosen: unknown): void {
  const html = document.documentElement
  html.dataset.activeBorder = typeof chosen === 'string' && ACTIVE_BORDERS.includes(chosen) ? chosen : 'divider-fade'
  if (modalityWatched) return
  modalityWatched = true
  html.dataset.inputModality = 'pointer'
  window.addEventListener('keydown', e => { if (e.key === 'Tab' || e.key.startsWith('Arrow')) html.dataset.inputModality = 'keyboard' }, true)
  window.addEventListener('pointerdown', () => { html.dataset.inputModality = 'pointer' }, true)
}

/** Compatibility entry point (dev pages, older call sites): light/dark only, current settings kept. */
export function installDesignVariables(_root?: HTMLElement, appearance: Appearance = current.dark ? 'dark' : 'light'): void {
  applyAppearance(appearance === 'dark')
}

function panelRoot(): HTMLElement {
  return document.getElementById('root') ?? document.body
}
