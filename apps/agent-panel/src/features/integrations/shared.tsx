// SPDX-License-Identifier: AGPL-3.0-only
// Small pieces the Integrations groups share: an action runner (busy + one problem line + one note) and the confirm step for a connector that a
// platform or the registry just made. The confirm step shows the EXACT address (masked when it is a credential) and starts nothing until the person
// presses Allow, exactly like Settings > Connectors.
import { Key } from '../../../../../src/features/agent-ui/Parts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { SeePlansButton } from '../../run/planNotice'
import { call } from '../agents/model'
import { STATE_TEXT, type ConnectorView } from '../connectors/model'

import { tr, trRich } from '../../ui/tr'
/** A failed IPC answer as the panel receives it; `upgrade` is set by main on Free when more allowance is what would fix it. */
export type Failure = { message: string; upgrade?: boolean }

export function useAct(): {
  busy: boolean
  problem: string | undefined
  /** Main said Upgrade would fix this (Free plan, daily allowance used up). */
  upgrade: boolean
  note: string | undefined
  act(fn: () => Promise<void>): Promise<void>
  fail(failure: string | Failure | undefined): void
  say(message: string | undefined): void
  mounted: React.MutableRefObject<boolean>
} {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const [upgrade, setUpgrade] = useState(false)
  const [note, setNote] = useState<string | undefined>()
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const act = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true)
    setProblem(undefined)
    setUpgrade(false)
    setNote(undefined)
    try {
      await fn()
    } finally {
      if (mounted.current) setBusy(false)
    }
  }, [])
  const fail = useCallback((f: string | Failure | undefined) => {
    setProblem(typeof f === 'string' || f === undefined ? f : f.message)
    setUpgrade(typeof f === 'object' && f !== null && f.upgrade === true)
  }, [])
  return { busy, problem, upgrade, note, act, fail, say: setNote, mounted }
}

/** One problem line. With `upgrade` (Free plan, the service's allowance is used up) it says so in the plan's own words, with "See plans" and the "use your own key" way out. */
export function Problem({ text, upgrade }: { text?: string; upgrade?: boolean }) {
  if (!text) return null
  return (
    <div className="ap-int__problembox">
      {upgrade ? <p className="ap-int__limit" role="status">{tr('pn.pay.limit.connected')}</p> : <p className="ap-int__problem" role="alert">{text}</p>}
      {upgrade && (
        <div className="ap-row" data-testid="upgrade-hint">
          <SeePlansButton />
          <span className="ap-int__small ap-muted">{tr("pn.integrations.shared.orConnectWithYourOwn")}</span>
        </div>
      )}
    </div>
  )
}

export function Note({ text }: { text?: string }) {
  return text ? <p className="ap-int__small" role="status">{text}</p> : null
}

/** The connectors a platform / registry entry made, each with its confirm step. */
export function ConnectorConfirm({ connectors, onChanged }: { connectors: ConnectorView[]; onChanged(): void | Promise<void> }) {
  const { busy, problem, act, fail } = useAct()
  if (connectors.length === 0) return null
  return (
    <ul className="ap-int__connectors" aria-label={tr("pn.integrations.shared.connectorsMadeHere")}>
      {connectors.map((c) => (
        <li key={c.id} className="ap-int__connector" data-state={c.state}>
          <div className="ap-int__row">
            <strong>{c.name}</strong>
            <span className="ap-muted ap-int__small">{STATE_TEXT[c.state]}</span>
          </div>
          {c.state === 'needs_confirmation' ? (
            <>
              <p className="ap-int__small">{tr("pn.integrations.shared.aciraWillConnectToExactly")}</p>
              <pre className="ap-int__cmd" aria-label={tr("pn.integrations.shared.exactAddressOf", { name: c.name })}>{c.commandLine}</pre>
              <Problem text={problem} />
              <div className="ap-row">
                <Key
                 
                 
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      const out = await call('connectors.toggle', { id: c.id, confirmCommandLine: c.commandLine })
                      if (!out.ok) fail(out.message)
                      await onChanged()
                    })
                  } kind="main">
                  {tr("pn.connectors.ConnectorsSection.allowAndStart")}
                </Key>
              </div>
            </>
          ) : (
            <p className="ap-int__small ap-muted">
              {trRich("pn.integrations.shared.everyCallStillAsksYou", { s: c.tools.length > 0 ? tr('pn.integrations.shared.toolsLead', { tools: tr('pn.n.tool', { count: c.tools.length }) }) : '' })}</p>
          )}
          {c.error && <p className="ap-int__problem">{c.error}</p>}
        </li>
      ))}
    </ul>
  )
}
