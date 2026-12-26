// SPDX-License-Identifier: AGPL-3.0-only
// The glyphs of the Audit log and the Backtest page: the browser's own EditorShape set (16 grid), one per kind of row (G-6: no second icon set).
import { EditorShape, type EditorIconName } from '@browser/components/EditorGlyph'

const OF_KIND: Record<string, EditorIconName> = {
  navigate: 'Globe2',
  click: 'SquareCheck', hover: 'SquareCheck', focus: 'SquareCheck', drag: 'SquareCheck', check: 'SquareCheck', uncheck: 'SquareCheck', select: 'SquareCheck', press: 'Keyboard',
  type: 'PenLine', fill: 'PenLine',
  tabs: 'Layers3', snapshot: 'Eye', read: 'Eye', grep: 'Search', screenshot: 'Eye', wait: 'Clock3', diff: 'Eye',
  scroll: 'ChevronDown',
  upload: 'Paperclip', download: 'ArrowDownToLine', file_write: 'FileText',
  tab_open: 'Layers3', tab_close: 'Layers3', tab_switch: 'Layers3', tab: 'Layers3',
  vault_fill: 'KeyRound',
  connector: 'Workflow', meta: 'Workflow',
  worker: 'Users',
  'approval.asked': 'ShieldQuestion', 'approval.answered': 'ShieldCheck', grant: 'UserRound',
  'quarantine.started': 'ShieldQuestion', 'quarantine.decided': 'ShieldCheck',
  card: 'ClipboardCheck', rule_change: 'ClipboardCheck',
  'run.started': 'Play', 'run.ended': 'Check', model: 'Sparkles', stop: 'Square', takeover: 'Pause', schedule: 'CalendarDays', memory: 'MessageSquare', external: 'Unplug', notice: 'Info', error: 'AlertTriangle',
}

export const glyphOf = (kind: string): EditorIconName => OF_KIND[kind] ?? 'Circle'

export function AuditGlyph({ kind, size = 16, className = '' }: { kind: string; size?: 14 | 16 | 20; className?: string }) {
  return (
    <svg className={`ed-editor-icon ap-icon ${className}`.trim()} width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">
      <EditorShape name={glyphOf(kind)} />
    </svg>
  )
}

/** The page glyphs of the two empty states (20). */
export function PageGlyph({ name, size = 20 }: { name: EditorIconName; size?: 14 | 16 | 20 }) {
  return (
    <svg className="ed-editor-icon ap-icon" width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">
      <EditorShape name={name} />
    </svg>
  )
}
