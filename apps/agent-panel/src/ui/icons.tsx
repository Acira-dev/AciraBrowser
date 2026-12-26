// SPDX-License-Identifier: AGPL-3.0-only
// The panel's icons are the browser's icons (80-design-system.md §8): the B14 single-line set (`LineIcon`, stroke 1.25-1.3
// on the 16 grid) where the browser has the glyph, the browser's 16-grid glyph map (`EditorShape`) for the rest, and
// `CheckMark` / `CrossMark` for every tick and cross. Names stay the Lucide names the panel used, so meanings are kept;
// sizes snap to the system's 16 / 14 / 12. Lucide is not used anywhere in the panel (guarded by ui/designGuard.test.ts).
import type { CSSProperties, ComponentType } from 'react'
import { CheckMark, CrossMark } from '@browser/components/CheckMark'
import { EditorShape, type EditorIconName } from '@browser/components/EditorGlyph'
import { LineIcon, type LineIconName } from '@browser/components/LineIcon'
import { Icon as OwnIcon, type IconName as OwnName } from '@browser/features/agent-ui/icons'
import aciraIcon from '@browser/../public/acira-icon.svg?url'

export interface IconProps {
  size?: number | string
  className?: string
  style?: CSSProperties
  strokeWidth?: number | string
  fill?: string
  'aria-hidden'?: boolean | 'true' | 'false'
  'aria-label'?: string
}
export type LucideIcon = ComponentType<IconProps>

/** 16 in rows/toolbars/headers, 14 inside chips and tabs, 12 for chevrons and inline meta (DS §8.2). */
export function iconSize(size: IconProps['size']): 12 | 14 | 16 {
  const n = Number(size ?? 16)
  return n >= 15 ? 16 : n >= 13 ? 14 : 12
}

function labelProps(p: IconProps) {
  const label = p['aria-label']
  return label ? { role: 'img' as const, 'aria-label': label } : { 'aria-hidden': true as const }
}

function glyph(name: EditorIconName, display: string): LucideIcon {
  const Icon = (p: IconProps) => {
    const px = iconSize(p.size)
    return <svg {...labelProps(p)} className={`ed-editor-icon ap-icon ${p.className ?? ''}`.trim()} style={p.style} width={px} height={px} viewBox="0 0 16 16" fill="currentColor" focusable="false"><EditorShape name={name} /></svg>
  }
  Icon.displayName = display
  return Icon
}

function line(name: LineIconName, display: string): LucideIcon {
  const Icon = (p: IconProps) => {
    const px = iconSize(p.size), label = p['aria-label']
    const svg = <LineIcon name={name} size={px} className={`ap-icon ${p.className ?? ''}`.trim()} style={p.style} />
    return label ? <span role="img" aria-label={label} className="ap-icon-label">{svg}</span> : svg
  }
  Icon.displayName = display
  return Icon
}

function mark(Mark: typeof CheckMark, display: string): LucideIcon {
  const Icon = (p: IconProps) => <Mark size={iconSize(p.size)} className={`ap-icon ${p.className ?? ''}`.trim()} style={p.style} {...(p['aria-label'] ? { 'aria-label': p['aria-label'] } : {})} />
  Icon.displayName = display
  return Icon
}

/** 21 Dec 2026: the agent's own two-tone set (@browser/features/agent-ui/icons.tsx) wherever it has the glyph; the browser's for the rest. Names stay, so meanings are kept. */
function own(name: OwnName, display: string): LucideIcon {
  const Glyph = (p: IconProps) => {
    const px = iconSize(p.size), label = p['aria-label'], svg = <OwnIcon name={name} size={px} className={`ap-icon ${p.className ?? ''}`.trim()} style={p.style} />
    return label ? <span role="img" aria-label={label} className="ap-icon-label">{svg}</span> : svg
  }
  Glyph.displayName = display
  return Glyph
}

/** Two glyphs the browser does not draw yet, on the line set's grid and stroke (16 grid, 1.25, round caps/joins).
 *  TODO(after B14 lands): move both into B/ui/lineIconSet.ts (DS §8.3) and map them with `line()`. */
function drawn(d: string, display: string): LucideIcon {
  const Icon = (p: IconProps) => {
    const px = iconSize(p.size)
    return <svg {...labelProps(p)} className={`li-icon ap-icon ${p.className ?? ''}`.trim()} style={p.style} width={px} height={px} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.25} strokeLinecap="round" strokeLinejoin="round" focusable="false"><path d={d} /></svg>
  }
  Icon.displayName = display
  return Icon
}

// Single-line set (B14).
export const X = own('x', 'X')
export const Play = own('film', 'Play')
export const Pause = own('pause', 'Pause')
export const Settings = own('gear', 'Settings')
export const RefreshCw = own('again', 'RefreshCw')
export const Clock = own('clock', 'Clock')
export const ArrowLeft = line('back', 'ArrowLeft')
export const ArrowRight = line('forward', 'ArrowRight')
export const Download = own('down2', 'Download')
export const BookmarkPlus = line('bookmark', 'BookmarkPlus')
export const History = own('clock', 'History')

// Ticks and crosses.
export const Check = own('check', 'Check')
export const CheckCircle2 = own('check', 'CheckCircle2')
export const CircleX = own('x', 'CircleX')

// The browser's 16-grid glyph map.
export const Lock = own('lock', 'Lock')
export const ChevronRight = own('right', 'ChevronRight')
export const ChevronDown = own('down', 'ChevronDown')
export const ShieldCheck = own('shield', 'ShieldCheck')
export const ShieldX = own('shield', 'ShieldX')
export const ShieldAlert = own('shield', 'ShieldAlert')
export const RotateCcw = own('again', 'RotateCcw')
export const Pencil = own('pen', 'Pencil')
export const FileText = own('file', 'FileText')
export const FileImage = own('frame', 'FileImage')
export const FileSpreadsheet = glyph('Table2', 'FileSpreadsheet')
export const FileCheck2 = glyph('FileCheck2', 'FileCheck2')
export const ArrowUp = own('up', 'ArrowUp')
export const ArrowDown = glyph('ArrowDownToLine', 'ArrowDown')
export const Trash2 = own('bin', 'Trash2')
export const Square = own('stop', 'Square')
export const CircleStop = own('stop', 'CircleStop')
export const Search = own('search', 'Search')
export const Minus = glyph('Minus', 'Minus')
export const Maximize2 = glyph('Maximize2', 'Maximize2')
export const Minimize2 = glyph('Minimize2', 'Minimize2')
export const ListChecks = own('list', 'ListChecks')
export const Scale = own('scale', 'Scale') // REVIEW H07: Test my rules (Backtest) weighs past tasks against the rules; the clock stays Chats' own

export const FolderOpen = glyph('FolderOpen', 'FolderOpen')
export const UserRound = own('people', 'UserRound')
export const TextQuote = glyph('MessageSquare', 'TextQuote')
export const Paperclip = own('file', 'Paperclip')
export const Layers = own('layers', 'Layers')
export const KeyRound = own('key', 'KeyRound')
export const Keyboard = glyph('Keyboard', 'Keyboard')
export const Globe = own('globe', 'Globe')
export const Film = own('film', 'Film')
export const Eye = own('eye', 'Eye')
export const ExternalLink = glyph('ExternalLink', 'ExternalLink')
export const Copy = own('copy', 'Copy')
export const ClipboardCopy = own('copy', 'ClipboardCopy')
export const CircleHelp = glyph('CircleHelp', 'CircleHelp')
export const CircleDashed = glyph('Circle', 'CircleDashed')
export const CircleAlert = own('info', 'CircleAlert')
export const AlertCircle = own('info', 'AlertCircle')
export const Info = own('info', 'Info')
export const AlertTriangle = glyph('AlertTriangle', 'AlertTriangle')
export const CalendarClock = own('clock', 'CalendarClock')
export const BellRing = own('bell', 'BellRing')
export const Ban = glyph('CircleSlash2', 'Ban')
export const Archive = glyph('Archive', 'Archive')
export const Ellipsis = own('dots3', 'Ellipsis')
export const Workflow = own('list', 'Workflow')

// R101 E3 (spec 2.8): the "+" is ONE path. The browser's `new` icon is four round-capped arms that meet at the centre; painted in a translucent ink
// (the quiet button's 64 %) their caps overlap there and read as a bright dot. One `d` with the same geometry has no overlap to paint twice.
export const Plus = own('plus', 'Plus')

// Glyphs of the empty chat's starter rows, the permission card's action classes and the thread notices (the browser's 16-grid map, spec 2.5 / 2.10).
export const Mail = own('mail', 'Mail')
export const Slash = glyph('Slash', 'Slash')
export const ShoppingBag = own('bag', 'ShoppingBag')
export const ClipboardCheck = glyph('ClipboardCheck', 'ClipboardCheck')
export const Send = own('send', 'Send')
export const Users = own('people', 'Users')
export const Bell = own('bell', 'Bell')
export const ArrowUpRight = glyph('ArrowUpRight', 'ArrowUpRight')
export const ArrowDownToLine = own('down2', 'ArrowDownToLine')
export const MessageSquare = glyph('MessageSquare', 'MessageSquare')
export const Zap = own('bolt', 'Zap')

// Drawn on the line grid until the browser's set has them.
/** Sign out: the door with the arrow leaving it. The browser has no log-out glyph, so it is drawn here on the same grid and stroke as the two above (the browser's own would replace it). */
export const LogOut = drawn('M6.5 3H4a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h2.5M10 5.5 12.5 8 10 10.5M12.5 8H6.5', 'LogOut')
export const Hand = own('hand', 'Hand')
// The browser's glyph set draws one shield (the same artwork for check and alert), so the warning shield (the safety check stopped or warned) is drawn here: a shield outline with a mark.
export const ShieldWarn = drawn('M8 2.25 3.5 3.9v3.6c0 2.9 1.9 4.9 4.5 6.25 2.6-1.35 4.5-3.35 4.5-6.25V3.9L8 2.25ZM8 5.9v2.6M8 10.6v.1', 'ShieldWarn')
// the pointer of a click / select / hover step on the run's track (the browser's set has no cursor)
export const Pointer = own('hand', 'Pointer')
export const LockOpen = drawn('M4.25 7.25h7.5a1 1 0 0 1 1 1v4.5a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1v-4.5a1 1 0 0 1 1-1ZM5.75 7.25V5a2.25 2.25 0 0 1 4.4-.7', 'LockOpen')

/** The agent is the Acira mark, never a robot (DS §13): the browser's own glyph of the mark (inline, currentColor; BrandIcon's
 *  image files are not part of the panel's build). */
/** DS §12: BrandIcon in the surrounding ink, no plate: the brand's icon file masks currentColor so it sits in a row like every glyph. */
export const AciraMark: LucideIcon = (p: IconProps) => {
  // i18n-ignore: a code token, never shown as text
  const px = Number(p.size) === 20 ? 20 : iconSize(p.size), image = `url("${aciraIcon}") center / contain no-repeat` // 20: the empty chat's mark (spec 1, G-6)
  return <span {...labelProps(p)} className={`ap-icon ap-brand-mark ${p.className ?? ''}`.trim()} style={{ display: 'inline-block', flex: 'none', width: px, height: px, background: 'currentColor', WebkitMask: image, mask: image, ...p.style }} />
}
AciraMark.displayName = 'AciraMark'
export const Bot = AciraMark
