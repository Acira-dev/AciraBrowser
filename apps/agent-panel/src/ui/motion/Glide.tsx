// SPDX-License-Identifier: AGPL-3.0-only
// A list whose rows change places (a rule that moves to another group once it is saved): every part marked `data-glide={id}` travels from where it stood to where it stands now, on the one curve, so the
// eye keeps the row it changed. The page is already in its new state when the movement starts; nothing waits for it. `watch` names the arrangement: only when it changes do the parts move (typing in a
// search field, or a row that opens, never starts it). The keyboard's place goes along with its row.
import { Component, type ReactNode } from 'react'
import { DUR, EZ, moves, pace } from '@browser/features/agent-ui/motion'

type Places = { tops: Map<string, number>; held?: string }
const parts = (root: HTMLElement): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('[data-glide]')]

/** What each part does: how far it has to travel (px, from its new place back to its old one), or 'new' for a part that was not there. */
export function travels(before: ReadonlyMap<string, number>, now: ReadonlyMap<string, number>): Map<string, number | 'new'> {
  const out = new Map<string, number | 'new'>()
  for (const [id, top] of now) { const was = before.get(id); if (was === undefined) out.set(id, 'new'); else if (Math.abs(was - top) >= 1) out.set(id, was - top) }
  return out
}

interface Props { watch: string; className?: string; style?: React.CSSProperties; children: ReactNode }
export class Glide extends Component<Props> {
  private root: HTMLDivElement | null = null
  private running: Animation[] = []
  private tops(): Map<string, number> { return new Map(this.root ? parts(this.root).map((el) => [el.dataset.glide!, el.getBoundingClientRect().top]) : []) }

  override getSnapshotBeforeUpdate(prev: Props): Places | null {
    if (prev.watch === this.props.watch || !this.root) return null
    const at = document.activeElement
    const held = at && this.root.contains(at) ? at.closest<HTMLElement>('[data-glide]')?.dataset.glide : undefined
    return { tops: moves() ? this.tops() : new Map(), ...(held ? { held } : {}) }
  }

  override componentDidUpdate(_prev: Props, _state: unknown, was: Places | null): void {
    if (!was || !this.root) return
    const all = parts(this.root)
    // a row drawn anew in another group lost the keyboard's place; its first control takes it back, the page does not scroll for it
    if (was.held && !this.root.contains(document.activeElement)) all.find((el) => el.dataset.glide === was.held)?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
    if (!moves() || was.tops.size === 0) return
    // two changes shortly after each other: the first movement is over where it stands (its place is in the snapshot), so the new places are read without it
    for (const a of this.running) a.cancel()
    const ms = DUR * pace(), go = travels(was.tops, this.tops())
    this.running = all.flatMap((el) => {
      const by = go.get(el.dataset.glide!)
      if (by === undefined) return []
      if (by === 'new') return [el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: EZ })]
      // the one that goes past others (rows are see-through) is faint while it passes them, so two lines of words never stand in each other
      const far = Math.abs(by) > el.offsetHeight * 1.5
      return [el.animate([{ translate: `0 ${by}px`, opacity: 1 }, ...(far ? [{ opacity: .3, offset: .35 }] : []), { translate: 'none', opacity: 1 }], { duration: ms, easing: EZ })]
    })
  }

  override render(): ReactNode { return <div ref={(el) => { this.root = el }} className={this.props.className} style={this.props.style}>{this.props.children}</div> }
}
