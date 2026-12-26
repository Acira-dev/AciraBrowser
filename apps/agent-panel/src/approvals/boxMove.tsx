// SPDX-License-Identifier: AGPL-3.0-only
/* A card leaves the box with its words, as the plan does (agent-ui/motion.ts). Without this its words went in one frame and an empty box closed after them (films of 25 Dec 2026: a question after Allow, Block or Stop, an error
 * after a new message). A card of the same kind that takes its place in the same frame is no leaving: only what differs has changed. In the thread, outside the box, nothing here plays. How a card comes is its own matter. */
import { useLayoutEffect, useRef, type RefObject } from 'react'
import { leaves } from '@browser/features/agent-ui/motion'
import { AskCard, type AskCardProps } from './AskCard'

export type BoxKind = 'question' | 'error'
interface How { /** asked as it is taken out: false = it was not answered, it only steps aside for another (questionStep.ts moves that) */ goes?: () => boolean; /** the box under it stands there all the time */ stands?: boolean }
const swaps = new Map<BoxKind, { done: boolean }>()

export function useBoxLeave(at: RefObject<HTMLElement | null>, kind: BoxKind, how: How = {}): void {
  const now = useRef(how); now.current = how
  useLayoutEffect(() => {
    const n = at.current, swap = swaps.get(kind); if (swap) swap.done = true
    return () => {
      const mine = { done: false }; swaps.set(kind, mine)
      if (now.current.goes?.() !== false) leaves(n, () => mine.done, now.current.stands)
      queueMicrotask(() => { if (swaps.get(kind) === mine) swaps.delete(kind) })
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
}

/** An ask card that stands in the box by itself. */
export function BoxCard({ kind, stands, ...card }: AskCardProps & { kind: BoxKind; stands?: boolean; [data: `data-${string}`]: string | undefined }) {
  const at = useRef<HTMLDivElement>(null)
  useBoxLeave(at, kind, { stands })
  return <AskCard ref={at} {...card} />
}
