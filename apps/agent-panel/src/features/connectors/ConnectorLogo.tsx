// SPDX-License-Identifier: AGPL-3.0-only
// The app logo of a connector (R101 LOGOS). One small tile used by Settings > Connectors rows, the directory list and details, the connect /
// sign-in sheet and the plan-card row that names an app (export it from here; CardAppRow takes it at merge).
//
// SECURITY (impersonation): a brand logo is shown ONLY for an entry of Acira's own ready-made list, matched by its catalog id, and only when
// the connection really goes to the address Acira pinned for that id. A server from the open directory, one the person added by address, or
// anything with `origin` set NEVER gets a brand logo, even when its name or namespace says "Slack": it gets the neutral monogram tile (its
// first letter). Logos are files bundled in the app (./icons/<catalogId>.svg); nothing is ever loaded from the network and no icon address of
// any registry entry is read.
import './connector-logo.css'

const RAW = import.meta.glob('./icons/*.svg', { query: '?raw', import: 'default', eager: true }) as Record<string, string>

interface Mark {
  /** data: address of the bundled file (an image in the panel, never fetched). */
  uri: string
  /** Near-black or near-white marks are drawn in the panel's own ink (a mask) so they stay visible in dark and light. */
  mono: boolean
}

const luminance = (hex: string): number => {
  const ch = (i: number): number => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * ch(0) + 0.7152 * ch(2) + 0.0722 * ch(4)
}

const MARKS: Record<string, Mark> = {}
for (const [path, svg] of Object.entries(RAW)) {
  const id = path.slice(path.lastIndexOf('/') + 1).replace(/\.svg$/, '')
  // The colours the file draws (fill / stop-color attributes). A multi-colour mark (Slack, the Microsoft apps, monday, ...) is always shown as the
  // image with its own colours; only a ONE-colour near-black / near-white mark (or one that sets no colour) is drawn in the panel ink.
  const colours = new Set([...svg.matchAll(/(?:fill|stop-color)="#([0-9a-fA-F]{6})"/g)].map((m) => m[1].toLowerCase()))
  const only = colours.size === 1 ? [...colours][0] : undefined
  const l = only ? luminance(only) : 0
  MARKS[id] = { uri: `data:image/svg+xml,${encodeURIComponent(svg.trim())}`, mono: colours.size === 0 || (only !== undefined && (l < 0.07 || l > 0.7)) }
}

/** The catalog ids that have a bundled logo (tests and the monogram list read this). */
export const BUNDLED_LOGO_IDS: readonly string[] = Object.keys(MARKS).sort()

export interface LogoSubject {
  /** The ready-made entry's id (`connector.catalogId`, `dirEntry.catalogId`). */
  catalogId?: string
  /** Set on a connector that came from the public directory or a pasted address: never a brand logo. */
  origin?: unknown
  /** Directory entries: only 'acira' may carry a brand logo. */
  source?: 'acira' | 'registry' | 'pasted'
  /** The address the connector really uses, and the address Acira pinned for this catalog id (both when known). */
  url?: string
  pinnedUrl?: string
}

const hostOnly = (u?: string): string => {
  try {
    return u ? new URL(u).host.toLowerCase() : ''
  } catch {
    return ''
  }
}

/** The bundled logo's id when this subject is an entry of our own verified catalog, else undefined (monogram). */
export function brandLogoId(s: LogoSubject): string | undefined {
  if (!s.catalogId || s.origin || (s.source && s.source !== 'acira')) return undefined
  if (!Object.prototype.hasOwnProperty.call(MARKS, s.catalogId)) return undefined
  // A connected row must really point at the address Acira pinned for this id (when both are known).
  if (s.url && s.pinnedUrl && hostOnly(s.url) !== hostOnly(s.pinnedUrl)) return undefined
  return s.catalogId
}

const monogram = (name: string): string => {
  const ch = Array.from(name.trim())[0]
  return ch ? ch.toLocaleUpperCase() : '?'
}

export function ConnectorLogo({ name, size, ...subject }: LogoSubject & { name: string; size?: 'md' | 'lg' }) {
  const id = brandLogoId(subject)
  const mark = id ? MARKS[id] : undefined
  if (id && mark) {
    return mark.mono ? (
      <span className="ap-logo" data-kind="brand" data-mono="" data-logo={id} data-size={size} aria-hidden="true">
        <span className="ap-logo__mask" style={{ maskImage: `url("${mark.uri}")`, WebkitMaskImage: `url("${mark.uri}")` }} />
      </span>
    ) : (
      <span className="ap-logo" data-kind="brand" data-logo={id} data-size={size} aria-hidden="true">
        <img src={mark.uri} alt="" draggable={false} />
      </span>
    )
  }
  return (
    <span className="ap-logo" data-kind="letter" data-size={size} aria-hidden="true">
      <span className="ap-logo__letter">{monogram(name)}</span>
    </span>
  )
}
