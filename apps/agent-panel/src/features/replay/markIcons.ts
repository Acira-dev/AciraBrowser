// SPDX-License-Identifier: AGPL-3.0-only
// R101 REPM: the icon of a marked moment: the chat's own (the key for the vault, the hand for a question to you, the shield for the safety check, the lock for a rule of yours). Shared by the list and the rail.
import { Hand, KeyRound, Lock, ShieldCheck, ShieldWarn, type LucideIcon } from '@/ui/icons'
import type { MarkKind } from './marks'

export const MARK_ICON: Record<MarkKind, LucideIcon> = { vault: KeyRound, hand: Hand, 'shield-ok': ShieldCheck, 'shield-alert': ShieldWarn as unknown as LucideIcon, rule: Lock }
