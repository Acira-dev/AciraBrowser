// SPDX-License-Identifier: AGPL-3.0-only
// The chat rows' own glyphs, drawn from the browser's 16-grid glyph map (the same EditorShape the panel's icons use): the rest come from '@/ui/icons'.
import { EditorShape, type EditorIconName } from '@browser/components/EditorGlyph'
import type { IconProps } from '@/ui/icons'

function glyph(name: EditorIconName, display: string) {
  const Icon = ({ size = 16, className, style }: IconProps) => {
    const px = Number(size) >= 15 ? 16 : Number(size) >= 13 ? 14 : 12
    return <svg aria-hidden="true" className={`ed-editor-icon ap-icon ${className ?? ''}`.trim()} style={style} width={px} height={px} viewBox="0 0 16 16" fill="currentColor" focusable="false"><EditorShape name={name} /></svg>
  }
  Icon.displayName = display
  return Icon
}

export const Pin = glyph('Pin', 'Pin')
export const FileDown = glyph('Download', 'FileDown')
