// SPDX-License-Identifier: AGPL-3.0-only
// Native date/time inputs (<input type=date|time|datetime-local|month|week>) cannot be typed into reliably: the visible
// text is a row of locale-ordered spinbutton segments inside a UA shadow root. The agent therefore gives the host input
// a ref (see snapshot/roles.ts) and sets its value in the canonical ISO form, the way the page itself would receive it.

export type TemporalType = 'date' | 'time' | 'datetime-local' | 'month' | 'week'

export const TEMPORAL_TYPES: ReadonlySet<string> = new Set<TemporalType>([
  'date',
  'time',
  'datetime-local',
  'month',
  'week',
])

export const TEMPORAL_FORMATS: Record<TemporalType, string> = {
  date: 'YYYY-MM-DD (e.g. 2026-03-14)',
  time: 'HH:MM in 24-hour time (e.g. 18:30), or 6:30 PM',
  'datetime-local': 'YYYY-MM-DDTHH:MM (e.g. 2026-03-14T18:30)',
  month: 'YYYY-MM (e.g. 2026-03)',
  week: 'YYYY-Www (e.g. 2026-W11)',
}

const pad = (n: number): string => String(n).padStart(2, '0')

function normalizeTime(raw: string): string | undefined {
  const m = /^\s*(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?\s*([ap])?\.?m?\.?\s*$/i.exec(raw)
  if (!m) return undefined
  let hour = Number(m[1])
  const minute = m[2] === undefined ? 0 : Number(m[2])
  const second = m[3]
  const meridiem = m[4]?.toLowerCase()
  if (meridiem) {
    if (hour < 1 || hour > 12) return undefined
    hour = (hour % 12) + (meridiem === 'p' ? 12 : 0)
  }
  if (hour > 23 || minute > 59) return undefined
  return `${pad(hour)}:${pad(minute)}${second === undefined ? '' : `:${second}`}`
}

function normalizeDate(raw: string): string | undefined {
  const m = /^\s*(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\s*$/.exec(raw)
  if (!m) return undefined
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined
  return `${m[1]}-${pad(month)}-${pad(day)}`
}

/** Canonical value for `type`, or undefined when `raw` is not a recognisable value of that type. */
export function normalizeTemporalValue(type: TemporalType, raw: string): string | undefined {
  switch (type) {
    case 'time':
      return normalizeTime(raw)
    case 'date':
      return normalizeDate(raw)
    case 'datetime-local': {
      const parts = /^\s*(\S+?)(?:[T ]+)(.+)$/.exec(raw)
      if (!parts) return undefined
      const date = normalizeDate(parts[1] as string)
      const time = normalizeTime(parts[2] as string)
      return date && time ? `${date}T${time}` : undefined
    }
    case 'month': {
      const m = /^\s*(\d{4})-(\d{1,2})\s*$/.exec(raw)
      if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return undefined
      return `${m[1]}-${pad(Number(m[2]))}`
    }
    case 'week': {
      const m = /^\s*(\d{4})-?W(\d{1,2})\s*$/i.exec(raw)
      if (!m || Number(m[2]) < 1 || Number(m[2]) > 53) return undefined
      return `${m[1]}-W${pad(Number(m[2]))}`
    }
  }
}
