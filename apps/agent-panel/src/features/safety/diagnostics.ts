// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Safety > Export diagnostics. Shapes of F's shell channels (desktop/agent/diagnostics.cjs):
//   diagnostics.preview -> { ok, files:[{name, bytes}], bytes, excluded:[...], fileName }   what the zip will hold, what it never holds
//   diagnostics.export  -> { ok:true, path, files, bytes } | { canceled:true } | { ok:false, message }   builds the zip, OS Save dialog
// Everything from main is shown as plain text (names and sizes only); the "never included" promise below is fixed copy the panel
// always shows, whatever main lists.
import { stripInvisible } from '../../ui/safeText'

import { tr } from '../../ui/tr'
export interface DiagnosticsFile { name: string; bytes: number }
export interface DiagnosticsPreview { files: DiagnosticsFile[]; bytes: number; excluded: string[]; fileName: string }
export type ExportOutcome = { kind: 'saved'; path?: string; files?: number; bytes?: number } | { kind: 'canceled' } | { kind: 'error'; message: string }

/** The headline promise, fixed copy. Main's `excluded` list is shown under it as the detail. */
export const NEVER_INCLUDED = tr("pn.safety.diagnostics.noKeysPasswordsPageContent")
export const FALLBACK_EXCLUDED = ['task text and titles', 'chat messages', 'page content and addresses beyond a host name', 'screenshots and recorded frames', 'saved memories', 'the password vault', tr("pn.safety.diagnostics.apiKeysTokensCookiesAnd")]

const text = (v: unknown, max: number): string => stripInvisible(typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim().slice(0, max)
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0)

/** Main's preview answer made safe to render; null when it is not a usable preview. */
export function normalizePreview(raw: unknown): DiagnosticsPreview | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (r.ok === false) return null
  const files = (Array.isArray(r.files) ? r.files : [])
    .map((f): DiagnosticsFile | null => {
      const o = f as Record<string, unknown> | null
      const name = text(o?.name, 80)
      return o && typeof o === 'object' && name ? { name, bytes: count(o.bytes) } : null
    })
    .filter((f): f is DiagnosticsFile => !!f)
    .slice(0, 40)
  if (files.length === 0) return null
  const excluded = (Array.isArray(r.excluded) ? r.excluded : []).map(e => text(e, 80)).filter(Boolean).slice(0, 12)
  return {
    files,
    bytes: count(r.bytes) || files.reduce((n, f) => n + f.bytes, 0),
    excluded: excluded.length > 0 ? excluded : FALLBACK_EXCLUDED,
    fileName: text(r.fileName, 80) || 'acira-diagnostics.zip',
  }
}

/** Main's export answer (or the error it threw) as one outcome. A cancelled Save dialog is not an error. */
export function normalizeExport(raw: unknown): ExportOutcome {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if (r.canceled === true) return { kind: 'canceled' }
  if (r.ok === true) return { kind: 'saved', path: text(r.path, 260) || undefined, files: count(r.files) || undefined, bytes: count(r.bytes) || undefined }
  return { kind: 'error', message: text(r.message, 200) || tr("pn.safety.diagnostics.couldnTExportTheDiagnostics") }
}
