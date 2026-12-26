// SPDX-License-Identifier: AGPL-3.0-only
// The usage ring (24 Dec 2026, drawing plans/ring): this month's use, around the account's picture in the chat header and, larger, at the top of its pop-up. It reads what the plan card's meter reads,
// creditsView(snapshot) (an older server: tasksView), and does no sums of its own, so the two can never disagree; the Plans page's bar reads the same (`accountRing`). The solid part is what the server has settled,
// the lighter part what running tasks hold. No account or no number: no ring, and the picture keeps its size. Colours at the limits ring's points (features/usage). It draws from the top, runs to a new value and
// leaves the way it came (account.css, no script); with reduced motion it is simply there.
import { useRef, type CSSProperties, type ReactNode } from 'react'
import { arcToneOf, type ArcTone } from '../../../../../src/features/usage/usage'
import { usePresence } from '../../ui/usePresence'
import { creditsView, tasksView, type AccountSnapshot } from './model'

export interface RingView { /** 0..1, settled */ used: number; /** 0..1, set aside for running tasks, never past the end */ held: number; /** 0..100, the meter's own number */ percent: number; tone: ArcTone }

export function accountRing(s: AccountSnapshot | null | undefined): RingView | null {
  if (!s || s.account.signedIn !== true) return null
  const c = creditsView(s)
  if (c) {
    if (c.level === 'out') return { used: 1, held: 0, percent: 100, tone: 'limit' }
    const used = Math.min(1, c.used / c.limit)
    // credits that are only held never close the ring or colour it as reached (DSNB4: "used all" is said when they are used)
    return { used, held: Math.min(1 - used, c.held / c.limit), percent: c.percent, tone: arcToneOf(Math.min(used, .999)) }
  }
  const t = tasksView(s)
  if (!t) return null
  return t.level === 'out' ? { used: 1, held: 0, percent: 100, tone: 'limit' } : { used: t.percent / 100, held: 0, percent: t.percent, tone: arcToneOf(Math.min(t.percent / 100, .999)) }
}

const LEAVE_MS = 460
const len = (f: number) => (f <= 0 ? 0 : f >= 1 ? 101 : Math.max(2, f * 100)) // a sliver is still seen; a used-up month closes the circle, so it reads without its colour
/** The picture (`children`) with its ring. `pop`: the large one of the pop-up; `leaving`: the pop-up goes, and the ring unwinds with it. */
export function AccountRing({ ring, pop = false, leaving = false, children }: { ring: RingView | null; pop?: boolean; leaving?: boolean; children: ReactNode }) {
  const last = useRef(ring)
  if (ring) last.current = ring
  const { mounted, closing } = usePresence(ring !== null, LEAVE_MS)
  const r = last.current, box = pop ? 54 : 26, line = pop ? 3 : 2, at = { cx: box / 2, cy: box / 2, r: (box - line) / 2, pathLength: 100 }
  const there = mounted && r !== null
  return (
    <span className="ap-acc-ring" data-pop={pop || undefined} data-there={(there && !closing) || undefined}>
      {there && r && (
        <svg className="ap-acc-ring__svg" data-testid={pop ? 'account-ring-pop' : 'account-ring'} data-tone={r.tone} data-closing={closing || leaving || undefined} width={box} height={box} viewBox={`0 0 ${box} ${box}`} aria-hidden="true" focusable="false" style={{ '--used': len(r.used), '--held': r.held > 0 ? len(r.used + r.held) : 0, strokeWidth: line } as CSSProperties}>
          <circle className="ap-acc-ring__track" {...at} />
          {r.held > 0 && <circle className="ap-acc-ring__held" {...at} />}
          {r.used > 0 && <circle className="ap-acc-ring__used" {...at} />}
        </svg>
      )}
      {children}
    </span>
  )
}
