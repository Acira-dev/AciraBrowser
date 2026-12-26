// SPDX-License-Identifier: AGPL-3.0-only
// The AI's own limit, as a ring around its logo in the message box. The founder asked for it on 14 Dec 2026 (LIMUI1, "a ring"); the message box's new look of 21 Dec drew the logo alone and lost it.
// It is the reading the limits ring always had (features/usage: the most constrained window the AI itself reports), the same points for the colours, and nothing else: an AI that reports nothing, a model on this
// computer or a sign-in that ran out has no ring, never an empty one and never a guess. The words are the first line of the button's tooltip; a press opens "Your AI", which has a bar for every window.
// It draws from the top when the reading arrives, runs to a new value and leaves the way it came (modelchip.css, no script); with reduced motion it is simply there.
// The ring stands BESIDE the logo, never around it in the markup: the box's movements look for the logo as the button's own child (features/agent-ui/motion.ts).
import { useRef, type CSSProperties } from 'react'
import { limitsOf, limitsSentence, usageKeyOf, useUsageOnOpen, useUsageReport, type ArcTone } from '@browser/features/usage/usage'
import { useTr } from '../../ui/tr'
import { usePresence } from '../../ui/usePresence'

export interface AiLimit { fraction: number; tone: ArcTone; stale: boolean; /** "5-hour limit: 62% used · resets 2:40 PM" */ text: string }

/** What the AI in use reports about its own limit, or null. `connection`: the model menu's key (`p:<id>` / `a:<id>`). */
export function useAiLimit(connection: string | undefined): AiLimit | null {
  const tr = useTr()
  const key = usageKeyOf(connection)
  const report = useUsageReport(key)
  useUsageOnOpen(key)
  const { ai } = limitsOf(report, undefined)
  if (!connection || ai.state !== 'reported' || ai.fraction === undefined) return null
  return { fraction: ai.fraction, tone: ai.tone ?? 'quiet', stale: ai.stale, text: limitsSentence(tr as never, { ai, show: true }) }
}

const LEAVE_MS = 460
export function AiLimitRing({ limit }: { limit: AiLimit | null }) {
  const last = useRef(limit)
  if (limit) last.current = limit
  const { mounted, closing } = usePresence(limit !== null, LEAVE_MS)
  const l = last.current
  if (!mounted || !l) return null
  // a sliver is still seen (1 % used is not an empty ring); a reached limit closes the circle, so it reads without its colour
  const at = l.fraction <= 0 ? 0 : l.fraction >= 1 ? 101 : Math.max(4, l.fraction * 100)
  return (
    <svg className="ap-ailimit" data-testid="ai-limit" data-tone={l.tone} data-stale={l.stale || undefined} data-closing={closing || undefined} width={24} height={24} viewBox="0 0 24 24" aria-hidden="true" focusable="false" style={{ '--at': at } as CSSProperties}>
      <circle className="ap-ailimit__track" cx="12" cy="12" r="11.25" pathLength={100} />
      {at > 0 && <circle className="ap-ailimit__arc" cx="12" cy="12" r="11.25" pathLength={100} />}
    </svg>
  )
}
