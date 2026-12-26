// SPDX-License-Identifier: AGPL-3.0-only
// D2: charts as inline SVG for the PDF path (the browser prints the HTML, so vector charts stay sharp and selectable). Column, bar,
// stacked column, line, area, pie and doughnut. Pure string output; every text is escaped.

import type { ChartSpec } from './spec'
import type { Palette } from './themes'
import { stripInline } from './text'

export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function niceMax(v: number): number {
  if (v <= 0) return 1
  const pow = 10 ** Math.floor(Math.log10(v))
  const n = v / pow
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10
  return step * pow
}

function fmt(v: number, unit?: string): string {
  const abs = Math.abs(v)
  const s = abs >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 0 }) : Number.isInteger(v) ? String(v) : v.toLocaleString('en-US', { maximumFractionDigits: 2 })
  if (!unit) return s
  return /^[$€£¥]$/.test(unit) ? `${unit}${s}` : unit === '%' ? `${s}%` : `${s} ${unit}`
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

export function chartSvg(c: ChartSpec, p: Palette, width = 640, height = 340): string {
  const colors = p.chart
  const font = `font-family="Segoe UI, Calibri, Arial, sans-serif"`
  const parts: string[] = []
  const title = c.title ? stripInline(c.title) : ''
  const top = title ? 46 : 22 // room for the title and for the value label above the tallest bar
  if (title) parts.push(`<text x="${width / 2}" y="22" text-anchor="middle" ${font} font-size="15" font-weight="700" fill="#${p.primary}">${esc(title)}</text>`)
  const pie = c.type === 'pie' || c.type === 'doughnut'
  const legend = pie || c.series.length > 1
  const legendH = legend && !pie ? 26 : 0

  if (pie) {
    const s = c.series[0]!
    const values = c.categories.map((_x, i) => Math.max(0, s.values[i] ?? 0))
    const total = values.reduce((a, b) => a + b, 0) || 1
    const cx = width * 0.34
    const cy = top + (height - top) / 2
    const r = Math.min(width * 0.28, (height - top) / 2 - 6)
    let angle = -Math.PI / 2
    values.forEach((v, i) => {
      const a2 = angle + (v / total) * Math.PI * 2
      const large = a2 - angle > Math.PI ? 1 : 0
      const x1 = cx + r * Math.cos(angle)
      const y1 = cy + r * Math.sin(angle)
      const x2 = cx + r * Math.cos(a2)
      const y2 = cy + r * Math.sin(a2)
      if (v > 0) {
        const d = v / total >= 0.9999 ? `M ${cx - r} ${cy} A ${r} ${r} 0 1 1 ${cx + r} ${cy} A ${r} ${r} 0 1 1 ${cx - r} ${cy}` : `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`
        parts.push(`<path d="${d}" fill="#${colors[i % colors.length]}" stroke="#fff" stroke-width="1.5"/>`)
        if (v / total >= 0.06) {
          const mid = (angle + a2) / 2
          const lr = c.type === 'doughnut' ? r * 0.78 : r * 0.62
          parts.push(`<text x="${cx + lr * Math.cos(mid)}" y="${cy + lr * Math.sin(mid) + 4}" text-anchor="middle" ${font} font-size="12" font-weight="700" fill="#fff">${Math.round((v / total) * 100)}%</text>`)
        }
      }
      angle = a2
    })
    if (c.type === 'doughnut') parts.push(`<circle cx="${cx}" cy="${cy}" r="${r * 0.5}" fill="#fff"/>`)
    c.categories.slice(0, 12).forEach((cat, i) => {
      const y = top + 14 + i * 22
      parts.push(`<rect x="${width * 0.68}" y="${y - 10}" width="12" height="12" rx="2" fill="#${colors[i % colors.length]}"/>`)
      parts.push(`<text x="${width * 0.68 + 20}" y="${y}" ${font} font-size="12" fill="#${p.text}">${esc(clip(cat, 26))}</text>`)
    })
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="${esc(title || 'chart')}">${parts.join('')}</svg>`
  }

  const horizontal = c.type === 'bar'
  const stacked = c.type === 'stacked_column'
  const left = horizontal ? 110 : 52
  const bottom = (horizontal ? 26 : 40) + legendH
  const plotW = width - left - 16
  const plotH = height - top - bottom
  const n = c.categories.length
  const all = c.series.flatMap((s) => s.values.slice(0, n))
  const stackTotals = c.categories.map((_x, i) => c.series.reduce((a, s) => a + Math.max(0, s.values[i] ?? 0), 0))
  const maxV = niceMax(stacked ? Math.max(...stackTotals, 0) : Math.max(...all, 0))
  const minV = Math.min(0, ...all)
  const span = maxV - minV || 1
  const ticks = 5
  const labelEvery = c.series.length * n <= 24
  // grid + axis labels
  for (let t = 0; t <= ticks; t++) {
    const v = minV + (span * t) / ticks
    if (horizontal) {
      const x = left + (plotW * t) / ticks
      parts.push(`<line x1="${x}" y1="${top}" x2="${x}" y2="${top + plotH}" stroke="#E3E7ED"/>`)
      parts.push(`<text x="${x}" y="${top + plotH + 16}" text-anchor="middle" ${font} font-size="11" fill="#${p.muted}">${esc(fmt(v, c.unit))}</text>`)
    } else {
      const y = top + plotH - (plotH * t) / ticks
      parts.push(`<line x1="${left}" y1="${y}" x2="${left + plotW}" y2="${y}" stroke="#E3E7ED"/>`)
      parts.push(`<text x="${left - 6}" y="${y + 4}" text-anchor="end" ${font} font-size="11" fill="#${p.muted}">${esc(fmt(v, c.unit))}</text>`)
    }
  }
  const band = (horizontal ? plotH : plotW) / n
  const zero = horizontal ? left + ((0 - minV) / span) * plotW : top + plotH - ((0 - minV) / span) * plotH
  c.categories.forEach((cat, i) => {
    if (horizontal) parts.push(`<text x="${left - 8}" y="${top + band * i + band / 2 + 4}" text-anchor="end" ${font} font-size="12" fill="#${p.text}">${esc(clip(cat, 16))}</text>`)
    else parts.push(`<text x="${left + band * i + band / 2}" y="${top + plotH + 16}" text-anchor="middle" ${font} font-size="${n > 8 ? 10 : 12}" fill="#${p.text}">${esc(clip(cat, n > 8 ? 9 : 14))}</text>`)
  })

  if (c.type === 'line' || c.type === 'area') {
    c.series.forEach((s, si) => {
      const color = colors[si % colors.length]!
      const pts = c.categories.map((_x, i) => {
        const v = s.values[i] ?? 0
        return [left + band * i + band / 2, top + plotH - ((v - minV) / span) * plotH] as const
      })
      if (c.type === 'area') parts.push(`<path d="M ${pts[0]![0]} ${top + plotH} ${pts.map((q) => `L ${q[0]} ${q[1]}`).join(' ')} L ${pts[pts.length - 1]![0]} ${top + plotH} Z" fill="#${color}" fill-opacity="0.22"/>`)
      parts.push(`<polyline points="${pts.map((q) => q.join(',')).join(' ')}" fill="none" stroke="#${color}" stroke-width="2.5" stroke-linejoin="round"/>`)
      pts.forEach((q, i) => {
        parts.push(`<circle cx="${q[0]}" cy="${q[1]}" r="3.5" fill="#${color}"/>`)
        if (labelEvery) parts.push(`<text x="${q[0]}" y="${q[1] - 8}" text-anchor="middle" ${font} font-size="10.5" fill="#${p.text}">${esc(fmt(s.values[i] ?? 0, c.unit))}</text>`)
      })
    })
  } else {
    const groups = stacked ? 1 : c.series.length
    const barW = Math.min(44, (band * 0.72) / groups)
    c.categories.forEach((_cat, i) => {
      let acc = 0
      c.series.forEach((s, si) => {
        const v = s.values[i] ?? 0
        const color = colors[si % colors.length]!
        if (horizontal) {
          const len = (Math.abs(v) / span) * plotW
          const x = v >= 0 ? zero : zero - len
          const y = top + band * i + (band - barW * groups) / 2 + barW * si
          parts.push(`<rect x="${x}" y="${y}" width="${len}" height="${barW - 2}" rx="2" fill="#${color}"/>`)
          if (labelEvery) parts.push(`<text x="${x + len + 4}" y="${y + barW / 2 + 3}" ${font} font-size="10.5" fill="#${p.text}">${esc(fmt(v, c.unit))}</text>`)
        } else if (stacked) {
          const h = (Math.max(0, v) / span) * plotH
          const x = left + band * i + (band - barW) / 2
          const y = zero - ((acc + Math.max(0, v)) / span) * plotH
          parts.push(`<rect x="${x}" y="${y}" width="${barW}" height="${h}" fill="#${color}"/>`)
          acc += Math.max(0, v)
        } else {
          const h = (Math.abs(v) / span) * plotH
          const x = left + band * i + (band - barW * groups) / 2 + barW * si
          const y = v >= 0 ? zero - h : zero
          parts.push(`<rect x="${x}" y="${y}" width="${barW - 2}" height="${h}" rx="2" fill="#${color}"/>`)
          if (labelEvery) parts.push(`<text x="${x + (barW - 2) / 2}" y="${(v >= 0 ? y : y + h) - 4}" text-anchor="middle" ${font} font-size="10.5" fill="#${p.text}">${esc(fmt(v, c.unit))}</text>`)
        }
      })
    })
  }
  if (legend) {
    let x = left
    const y = height - 10
    c.series.forEach((s, i) => {
      parts.push(`<rect x="${x}" y="${y - 10}" width="12" height="12" rx="2" fill="#${colors[i % colors.length]}"/>`)
      parts.push(`<text x="${x + 18}" y="${y}" ${font} font-size="12" fill="#${p.text}">${esc(clip(s.name, 24))}</text>`)
      x += 28 + Math.min(s.name.length, 24) * 7
    })
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="${esc(title || 'chart')}">${parts.join('')}</svg>`
}
