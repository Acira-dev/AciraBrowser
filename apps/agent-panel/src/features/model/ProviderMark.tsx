// SPDX-License-Identifier: AGPL-3.0-only
// A connection's mark (100 §3.5): the provider's own monochrome logo in the surrounding ink, never a letter in a square.
// Callers say WHAT it is (a provider, a coding agent); providerLogos.tsx owns the drawings.
import type { ProviderInfo } from '../../ipc/types'
import { BrandMark, markIdFor, type MarkId } from './providerLogos'
import './modelchip.css'

/** The mark of a saved connection: its subscription (Claude / ChatGPT / Gemini plan) first, then its kind. */
export const markOfProvider = (p: Pick<ProviderInfo, 'kind' | 'local' | 'subscription'>): MarkId => markIdFor({ kind: p.kind, local: p.local, subscription: p.subscription?.name ?? p.subscription?.id })

/** The mark of a coding agent by its name or id ("Claude Code", "Codex", "Gemini CLI"). */
export const markOfAgent = (name: string): MarkId => markIdFor({ agent: name })

export function ProviderMark({ mark, size = 16 }: { mark: MarkId; size?: 14 | 16 | 20 }) {
  return <BrandMark id={mark} size={size} className="ap-pmark" />
}
