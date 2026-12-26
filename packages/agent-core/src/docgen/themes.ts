// SPDX-License-Identifier: AGPL-3.0-only
// D2: the default designs. One restrained palette per theme (a dominant dark tone, one accent, a pale tint for table bands) and two fonts
// that ship with Office everywhere (Calibri for text; Cambria is available for headings in the serif look). Hex values are written
// WITHOUT "#" because the OOXML libraries corrupt a file that has one.

import type { ThemeId } from './spec'

export interface Palette {
  id: ThemeId
  /** Dark brand tone: titles, table headers, dark slides. */
  primary: string
  /** One sharp accent: links, key numbers, first chart series. */
  accent: string
  /** Very light tint for banded rows and soft panels. */
  tint: string
  text: string
  muted: string
  border: string
  /** Chart series colors, in order. */
  chart: string[]
  headingFont: string
  bodyFont: string
}

const BASE = { text: '222B36', muted: '5F6B7A', border: 'D5DBE3', headingFont: 'Calibri', bodyFont: 'Calibri' }

export const PALETTES: Record<ThemeId, Palette> = {
  ocean: { id: 'ocean', primary: '1F3A5F', accent: '2E75B6', tint: 'EAF1F8', chart: ['2E75B6', '1F3A5F', 'F2A33A', '5AA9A0', '8E9AAB', 'C0504D'], ...BASE },
  forest: { id: 'forest', primary: '1E4D3B', accent: '3E8E5A', tint: 'EAF3EE', chart: ['3E8E5A', '1E4D3B', 'D9A441', '4F8FA3', '8E9A90', 'B5523B'], ...BASE },
  graphite: { id: 'graphite', primary: '2B2F36', accent: '3D7FC4', tint: 'F0F2F5', chart: ['3D7FC4', '2B2F36', 'E0A030', '49A89B', '8E96A3', 'C05A4F'], ...BASE },
  berry: { id: 'berry', primary: '5B2A45', accent: 'A23E6E', tint: 'F7ECF2', chart: ['A23E6E', '5B2A45', 'E0A030', '4F8FA3', '9A8E96', '3E8E5A'], ...BASE },
  sunset: { id: 'sunset', primary: '7A2E1F', accent: 'D9622B', tint: 'FBF0E8', chart: ['D9622B', '7A2E1F', 'E0A030', '4F8FA3', '9A928E', '3E8E5A'], ...BASE },
  slate: { id: 'slate', primary: '33415C', accent: '5C6BC0', tint: 'EEF0F7', chart: ['5C6BC0', '33415C', 'E0A030', '49A89B', '8E96A3', 'C05A4F'], ...BASE },
}

/** Strips a leading "#" and upper-cases; undefined when it is not a 6-digit hex. */
export function cleanHex(value: string | undefined): string | undefined {
  if (!value) return undefined
  const m = /^#?([0-9a-fA-F]{6})$/.exec(value.trim())
  return m ? m[1]!.toUpperCase() : undefined
}

export function paletteFor(theme: ThemeId | undefined, accent?: string): Palette {
  const base = PALETTES[theme ?? 'ocean'] ?? PALETTES.ocean
  const a = cleanHex(accent)
  if (!a) return base
  return { ...base, accent: a, chart: [a, ...base.chart.slice(1)] }
}

/** Black or white, whichever reads better on `fill`. */
export function readableOn(fill: string): string {
  const n = Number.parseInt(fill, 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '1A1A1A' : 'FFFFFF'
}

/** Blends `fill` towards white by `amount` (0..1): a soft tint of any hex color. */
export function lighten(fill: string, amount: number): string {
  const n = Number.parseInt(fill, 16)
  const mix = (c: number) => Math.round(c + (255 - c) * amount)
  const r = mix((n >> 16) & 255)
  const g = mix((n >> 8) & 255)
  const b = mix(n & 255)
  return [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()
}
