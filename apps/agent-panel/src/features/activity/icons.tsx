// SPDX-License-Identifier: AGPL-3.0-only
// The one glyph Activity needs that ui/icons.tsx does not export: the browser's own `Activity` (EditorShape, 16 grid). Sizes 16, and 20 in the empty state only (G-6).
import { EditorShape } from '@browser/components/EditorGlyph'

export function ActivityGlyph({ size = 16, className = '' }: { size?: 16 | 20; className?: string }) {
  return (
    <svg className={`ed-editor-icon ap-icon ${className}`.trim()} width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">
      <EditorShape name="Activity" />
    </svg>
  )
}
