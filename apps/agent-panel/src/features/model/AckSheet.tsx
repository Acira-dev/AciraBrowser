// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-13: the chat's "{agent} needs your OK first" card (a coding agent with limited isolation was asked to run a task and the person has not confirmed it yet) opens this: the same small
// confirm sheet as the Connect lists ("Use {agent} with limited isolation?", three plain lines, "Use it" / "Cancel"). "Use it" records the confirmation through the core's own door
// (acp.select with acknowledge): nothing here starts an agent, the core still refuses to start a limited agent that was not confirmed. Then the task is tried again.
import { useEffect, useState } from 'react'
import { LimitedSheet, coreLines, type LimitedAgent } from '@browser/features/connect-ai'
import { ipc } from '../../ipc/client'
import { setCodingAgentFrom, showToast } from '../../state/app'
import { useTr } from '../../ui/tr'
import { agentNameOf, agentTitle, type CodingAgentsView } from './CodingAgents'
import { useConnectWords } from './connectWords'

export function AckSheet({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  useTr()
  useConnectWords()
  const [agent, setAgent] = useState<LimitedAgent | undefined>()
  useEffect(() => {
    let live = true
    // what the core knows about this agent (its three lines); without an answer the sheet still opens with the agent's name and the generic note, and the core remains the gate
    void ipc().invoke<CodingAgentsView>('acp.status', {})
      .then(v => v?.agents?.find(a => a.id === id))
      .catch(() => undefined)
      .then(row => { if (live) setAgent({ name: row ? agentTitle(row) : agentNameOf(id), ...(row && coreLines(row.isolationLines) ? { lines: coreLines(row.isolationLines)! } : {}), ...(row?.isolationNote ? { note: row.isolationNote } : {}) }) })
    return () => { live = false }
  }, [id])
  if (!agent) return null
  const confirm = async (): Promise<void> => {
    try {
      const v = await ipc().invoke<CodingAgentsView>('acp.select', { id, acknowledge: true })
      if (v?.agents) setCodingAgentFrom(v)
      onDone()
    } catch (e) {
      onClose()
      showToast((e instanceof Error ? e.message : String(e)).replace(/^[a-z_]+:\s*/i, '').slice(0, 200) || agent.name)
    }
  }
  return <LimitedSheet agent={agent} mode="confirm" onClose={onClose} onUse={() => void confirm()} />
}
