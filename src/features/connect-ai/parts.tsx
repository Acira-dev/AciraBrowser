// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-2: small pieces every view of the Connect component shares. Icons are the browser's own sets (LineIcon / EditorGlyph), the loader is its DotMatrix.
import { ct } from './strings'
import { useEffect, useState, type ReactNode } from 'react'
import { DotMatrix } from '../../components/DotMatrix'
import { EditorGlyph, type EditorIconName } from '../../components/EditorGlyph'
import { LineIcon } from '../../components/LineIcon'
import { BrandMark, type MarkId } from './marks'
import { systemReducedMotion } from '../../ui/sharedMotion';

/** The Acira symbol from two image files (colour for light surfaces, white for dark): a host whose build has no BrandIcon assets passes this as `brand`. Tone follows the surface (--brand-tone). */
export function ToneImage({ light, dark, size }: { light: string; dark: string; size: number }) {
  return <span className="cai-brand" style={{ width: size, height: size }}><img className="cai-brand-img is-light" src={light} alt="" width={size} height={size} draggable={false} /><img className="cai-brand-img is-dark" src={dark} alt="" width={size} height={size} draggable={false} /></span>
}

export const Glyph = ({ name, className }: { name: EditorIconName; className?: string }) => <EditorGlyph name={name} className={className} />

/** 12 px chevron, the browser's own drawing (stroke 1.25). */
export function Chevron({ dir = 'right' }: { dir?: 'right' | 'down' }) {
  const d = dir === 'right' ? 'M4.75 3.5L7.25 6L4.75 8.5' : 'M3.5 4.75L6 7.25L8.5 4.75'
  return <svg className="cai-chev" viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d={d} /></svg>
}

/** 16 px check (stroke 1.5), accent when it says "connected". */
export function Check({ className }: { className?: string }) {
  return <svg className={className ?? 'cai-check'} viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="M3.5 8.25L6.5 11.25L12.5 4.75" /></svg>
}

/** 16 px cross for a failed sign-in. */
export function Cross() {
  return <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true" focusable="false"><path d="M4.5 4.5L11.5 11.5M11.5 4.5L4.5 11.5" /></svg>
}

/** Motion is off (the app's Reduce motion setting, or the system's): the loader rests on its still frame. */
export function useReducedMotion(): boolean {
  const read = () => typeof document !== 'undefined' && (document.querySelector('.app')?.getAttribute('data-reduced-motion') === 'true' || systemReducedMotion())
  const [reduced, set] = useState(read)
  useEffect(() => {
    if (typeof matchMedia !== 'function') return
    const q = matchMedia('(prefers-reduced-motion: reduce)'), on = () => set(read())
    q.addEventListener?.('change', on)
    return () => q.removeEventListener?.('change', on)
  }, [])
  return reduced
}

export function Loader({ size = 14 }: { size?: 14 | 16 }) {
  return <DotMatrix preset="loader" size={size} reducedMotion={useReducedMotion()} />
}

/** The 28 / 40 plate a mark or glyph sits on (inset 1 px 6 % ink). */
export function Plate({ children, sm = false }: { children: ReactNode; sm?: boolean }) {
  return <span className={`cai-plate${sm ? ' sm' : ''}`}>{children}</span>
}

export function MarkPlate({ mark, sm = true }: { mark: MarkId; sm?: boolean }) {
  return <Plate sm={sm}><BrandMark id={mark} size={sm ? 16 : 20} /></Plate>
}

/** A way's own view starts with this: a back arrow (28 quiet button, its glyph on the content edge), the title, optionally preceded by a plate. */
export function Head({ title, lead, onBack }: { title: string; lead?: ReactNode; onBack: () => void }) {
  return (
    <div className="cai-head">
      <button type="button" className="cai-back" aria-label={ct('back')} onClick={onBack}><LineIcon name="back" size={16} /></button>
      <span className="cai-head-title">{lead}<span className="cai-head-name">{title}</span></span>
      <span />
    </div>
  )
}

/** Grows open and closed with a height animation (grid 0fr to 1fr, 200 ms); never a jump. The caller keeps the last content mounted while it closes. */
export function Expand({ open, children }: { open: boolean; children: ReactNode }) {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!open) { setShown(false); return }
    const id = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(id)
  }, [open])
  return <div className="cai-expand" data-open={open && shown ? '' : undefined} aria-hidden={!open} inert={!open}><div className="cai-expand-body">{children}</div></div>
}
