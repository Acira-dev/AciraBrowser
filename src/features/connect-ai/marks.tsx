// SPDX-License-Identifier: AGPL-3.0-only
// Provider marks (100 section 3.5, 105 section 2.3). Monochrome 24-grid marks drawn with `currentColor`, path data in markPaths.ts (vendored from @lobehub/icons, MIT).
// A provider with no third-party mark gets the browser's own neutral glyph (Globe2); never a letter, never a dashed placeholder (spec 105 section 2.3).
// The Acira symbol is its own brand file, not part of this table.
import { useId, type ReactElement } from 'react'
import { EditorGlyph } from '../../components/EditorGlyph'
import { MARK_PATHS } from './markPaths'

/** A key of MARK_PATHS, or 'acira' / 'custom' / 'local' (neutral glyphs). Any other string draws the neutral glyph too. */
export type MarkId = string

const CLAUDE_ORANGE = '#D97757'
const GEMINI_STOPS: Array<[string, string]> = [['0%', '#1C7DFF'], ['52.021%', '#1C69FF'], ['100%', '#F0DCD6']]

/** Preset / provider ids whose mark is another id (regional or product variants of the same brand). */
const ALIAS: Record<string, MarkId> = {
  'ollama-cloud': 'ollama', 'cloudflare-gateway': 'cloudflare', 'cloudflare-workers': 'cloudflare', google: 'gemini', vertexai: 'vertex', 'github-copilot': 'copilot',
  'chatgpt-codex': 'openai', chatgpt: 'openai', codex: 'openai', 'claude-code': 'claude', 'gemini-cli': 'gemini', anthropic: 'anthropic', 'moonshot-cn': 'moonshot', 'z-ai': 'zai',
  'kimi-coding': 'kimi', 'opencode-go': 'opencode',
}

export const hasMark = (id: string): boolean => Object.prototype.hasOwnProperty.call(MARK_PATHS, id)

/**
 * The one mark a connection shows: a provider kind / preset id, a coding agent's name or id, or a subscription sign-in. Anything unknown is a neutral glyph.
 * (Kept compatible with the panel's old `markIdFor`: a Claude subscription, agent or `anthropic` kind shows the Claude mark everywhere except the key list, which names Anthropic.)
 */
export function markIdFor(what: { kind?: string; agent?: string; subscription?: string; preset?: string; local?: boolean } | string | undefined): MarkId {
  const w = typeof what === 'string' ? { agent: what, kind: what } : what ?? {}
  const text = `${w.subscription ?? ''} ${w.agent ?? ''}`.toLowerCase()
  if (/claude/.test(text)) return 'claude'
  if (/copilot/.test(text)) return 'copilot'
  if (/codex|chatgpt/.test(text)) return 'openai'
  if (/gemini/.test(text)) return 'gemini'
  if (/openrouter/.test(text)) return 'openrouter'
  if (/grok|xai/.test(text)) return 'grok'
  if (/kimi/.test(text)) return 'kimi'
  if (/qwen/.test(text)) return 'qwen'
  if (/\bmeta\b|muse/.test(text)) return 'meta'
  const preset = w.preset?.toLowerCase()
  if (preset) return markOfId(preset)
  switch (w.kind) {
    case 'anthropic': return 'claude' // the tile is named Claude: one mark for Claude everywhere (UX pass FC, U3-05)
    case 'openai': return 'openai'
    case 'google': return 'gemini'
    case 'openrouter': return 'openrouter'
    case 'ollama': return 'ollama'
    case 'lmstudio': return 'lmstudio'
    case 'acira': return 'acira'
    case 'openai-compatible': return 'custom'
    default: return w.local ? 'local' : /anthropic/.test(String(w.kind)) ? 'anthropic' : /openai/.test(String(w.kind)) ? 'openai' : 'custom'
  }
}

/** The mark of a provider or preset id as listed ("anthropic" shows the Anthropic mark, "groq" Groq). Unknown ids are neutral. */
export function markOfId(id: string): MarkId {
  const key = ALIAS[id] ?? id
  return hasMark(key) ? key : 'local'
}

/** `color`: the brand's own colour (a 24 px mark in a plate); everywhere else the mark is `currentColor`. */
export function BrandMark({ id, size = 16, color = false, className = '' }: { id: MarkId; size?: 14 | 16 | 20 | 24 | 56; color?: boolean; className?: string }): ReactElement {
  const gid = useId()
  const paths = hasMark(id) ? MARK_PATHS[id] : undefined
  const cls = `ap-brand cai-mark-svg ${className}`.trim()
  if (!paths) return <EditorGlyph name={id === 'custom' || id === 'acira' ? 'Layers3' : 'Globe2'} className={cls} />
  const draw = (fill?: string) => paths.map((p, i) => <path key={i} d={p.d} opacity={p.opacity} fillRule={p.fillRule} clipRule={p.clipRule} fill={fill} />)
  const wrap = (children: ReactElement | ReactElement[]) => <svg className={cls} width={size} height={size} viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true" focusable="false">{children}</svg>
  if (color && id === 'claude') return wrap(<g fill={CLAUDE_ORANGE} fillRule="nonzero">{draw()}</g>)
  if (color && id === 'gemini') {
    return wrap(<>
      <defs><linearGradient id={gid} x1="0%" x2="68.73%" y1="100%" y2="30.395%">{GEMINI_STOPS.map(([o, c]) => <stop key={o} offset={o} stopColor={c} />)}</linearGradient></defs>
      <g fill={`url(#${gid})`} fillRule="nonzero">{draw()}</g>
    </>)
  }
  return wrap(<>{draw()}</>)
}
