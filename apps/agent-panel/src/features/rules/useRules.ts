// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useRef, useState } from 'react'
import { useActiveRun, useRun } from '../../state/runs'
import { listRules } from './api'
import { FALLBACK_DEFAULTS, hostOf, type RuleDefaultInfo, rulesChipCount, scopeLabel, type StoredRule } from './model'

import { tr } from '../../ui/tr'
export interface RulesData {
  rules: StoredRule[]
  defaults: RuleDefaultInfo[]
  loaded: boolean
  error?: string
  /** CUT4: the cut panel has no delivered default rows (offline) */
  unavailable?: true
  refresh: () => Promise<void>
}

/** Saved rules plus the shipped defaults from main (falls back to the mirrored table until main answers). */
export function useRulesData(): RulesData {
  const [state, setState] = useState<{ rules: StoredRule[]; defaults: RuleDefaultInfo[]; loaded: boolean; error?: string; unavailable?: true }>({ rules: [], defaults: [...FALLBACK_DEFAULTS], loaded: false })
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const refresh = useCallback(async () => {
    try {
      const data = await listRules()
      if (alive.current) setState({ rules: data.rules, defaults: data.defaults, loaded: true, ...(data.unavailable ? { unavailable: true as const } : {}) }) // CUT4
    } catch (e) {
      if (alive.current) setState((s) => ({ ...s, loaded: true, error: e instanceof Error ? e.message : tr("pn.rules.useRules.couldNotLoadYourRules") }))
    }
  }, [])
  useEffect(() => {
    void refresh()
  }, [refresh])
  return { ...state, refresh }
}

/**
 * The number on the Rules chip under the composer: rules applied for this task plus saved rules for its sites. The shell passes
 * it as `count` to the chip; it updates when the card is applied (a new `card` event for the run).
 */
export function useRulesChipCount(chatId: string, runId?: string): number {
  const explicit = useRun(runId)
  const active = useActiveRun(chatId)
  const run = explicit ?? active
  const { rules } = useRulesData()
  const card = Object.values(run?.cards ?? {})
    .filter((c) => c.state === 'applied' || c.state === 'draft')
    .sort((a, b) => a.revision - b.revision)
    .at(-1)
  const hosts = card?.sites.map(hostOf) ?? []
  const saved = rules.filter((r) => r.scope !== 'general' && (hosts.length === 0 || hosts.includes(scopeLabel(r)))).length
  return rulesChipCount(card, saved)
}
