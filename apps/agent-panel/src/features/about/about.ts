// SPDX-License-Identifier: AGPL-3.0-only
// Settings > About. Shapes of F's shell channels (desktop/agent/about.cjs):
//   about.info       -> { name, version, packaged, platform, arch, engine:{electron, chrome}, license:{id, name, url}, files:{license, notices, source}, links:{terms, privacy, refund, support, supportEmail, source} }
//   about.openLegal  -> { ok:true } | { ok:false, message }       {which:'license'|'notices'|'source'}: a file that ships with the app, opened by the system's own viewer
// Everything from main is shown as plain text; an address is used only when it is a plain https one (the shell opens it in a tab).
import { stripInvisible } from '../../ui/safeText'

import { tr, currentLocale } from '../../ui/tr'
export interface AboutLinks { terms: string | null; privacy: string | null; refund: string | null; support: string | null; supportEmail: string | null; source: string | null }
export interface AboutInfo {
  name: string
  version: string
  /** An installed build: addresses that are not set are a release problem, not something to tell the customer. */
  packaged: boolean
  engine: string
  license: { id: string; name: string; url: string }
  files: { license: boolean; notices: boolean; source: boolean }
  links: AboutLinks
  /** BLD-1 item 2: the commit and when the browser UI and the agent UI were built; `mixed` names the older one when they are more than a few minutes apart. */
  build: AboutBuild | null
}
export interface AboutBuild { commit: string; chromeBuiltAt: string; panelBuiltAt: string; mixed: '' | 'browser' | 'agent' }

/** The licence this program is distributed under: fixed copy, shown even when main cannot be reached. */
export const FALLBACK_LICENSE = { id: 'AGPL-3.0-only', name: tr("pn.about.gnuAfferoGeneralPublicLicense"), url: 'https://www.gnu.org/licenses/agpl-3.0.html' }

const text = (v: unknown, max: number): string => stripInvisible(typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim().slice(0, max)

/** A plain https address with no credentials, else null. */
export function httpsLink(v: unknown): string | null {
  const raw = text(v, 2048)
  try {
    const u = new URL(raw)
    return u.protocol === 'https:' && !u.username && !u.password ? u.toString() : null
  } catch {
    return null
  }
}
const email = (v: unknown): string | null => { const s = text(v, 254); return /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']{2,}$/.test(s) ? s : null }

/** Main's answer made safe to render; null when it is not usable. */
export function normalizeAbout(raw: unknown): AboutInfo | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const version = text(r.version, 40)
  if (!version) return null
  const lic = (r.license && typeof r.license === 'object' ? r.license : {}) as Record<string, unknown>
  const files = (r.files && typeof r.files === 'object' ? r.files : {}) as Record<string, unknown>
  const l = (r.links && typeof r.links === 'object' ? r.links : {}) as Record<string, unknown>
  const eng = (r.engine && typeof r.engine === 'object' ? r.engine : {}) as Record<string, unknown>
  const electron = text(eng.electron, 20), chrome = text(eng.chrome, 30)
  return {
    name: text(r.name, 40) || tr("pn.about.aciraAgentic"),
    version,
    packaged: r.packaged === true,
    engine: electron || chrome ? [electron && `Electron ${electron}`, chrome && `Chromium ${chrome}`].filter(Boolean).join(', ') : '',
    license: { id: text(lic.id, 40) || FALLBACK_LICENSE.id, name: text(lic.name, 100) || FALLBACK_LICENSE.name, url: httpsLink(lic.url) || FALLBACK_LICENSE.url },
    files: { license: files.license === true, notices: files.notices === true, source: files.source === true },
    build: normalizeBuild(r.build),
    links: { terms: httpsLink(l.terms), privacy: httpsLink(l.privacy), refund: httpsLink(l.refund), support: httpsLink(l.support), supportEmail: email(l.supportEmail), source: httpsLink(l.source) },
  }
}

function normalizeBuild(raw: unknown): AboutBuild | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const commit = /^[0-9a-f]{7,40}$/i.test(String(r.commit ?? '')) ? String(r.commit).slice(0, 8) : ''
  const when = (v: unknown): string => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? new Date(t).toISOString() : '' }
  const chromeBuiltAt = when(r.chromeBuiltAt), panelBuiltAt = when(r.panelBuiltAt)
  if (!commit && !chromeBuiltAt && !panelBuiltAt) return null
  return { commit, chromeBuiltAt, panelBuiltAt, mixed: r.mixed === 'browser' || r.mixed === 'agent' ? r.mixed : '' }
}

/** "Nov 18, 5:42 PM" in the person's own language and clock. */
export function buildTime(iso: string): string {
  const t = Date.parse(iso)
  return Number.isFinite(t) ? new Date(t).toLocaleString(currentLocale(), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''
}

export type OpenOutcome = { kind: 'opened' } | { kind: 'error'; message: string }
export function normalizeOpen(raw: unknown): OpenOutcome {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if (r.ok === true) return { kind: 'opened' }
  return { kind: 'error', message: text(r.message, 200) || tr("pn.about.couldnTOpenThatDocument") }
}

/** Shown where the source address belongs while the founder has not set one (a placeholder, never a dead link). */
export const SOURCE_PLACEHOLDER = tr("pn.about.thePublicAddressOfThe")
