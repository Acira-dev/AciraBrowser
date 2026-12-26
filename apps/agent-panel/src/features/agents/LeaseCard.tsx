// SPDX-License-Identifier: AGPL-3.0-only
// The lease consent card (F23): the user starts the lease, the token alone cannot act. Sites (editable), read-only
// unless "allow actions" is ticked, a duration up to 4 hours. All wording is fixed here; the agent's own name is shown
// as a quoted label only. Esc never answers this card (Esc means Stop, handled by the shell).
import { AskCard } from '../../approvals/AskCard'
import { Key, TextButton } from '../../../../../src/features/agent-ui/Parts'
import { MenuSelect } from '../../ui/MenuSelect'
import { useRef, useState } from 'react'
import { AciraMark } from '@/ui/icons'
import { useRestoreComposerFocus } from '../../approvals/focus'
import './agents.css'
import { call, DURATIONS, isLocalOrigin, siteName } from './model'

import { tr, trRich, listFacts } from '../../ui/tr'
import { unitWords } from '../../ui/units'
export interface LeaseCardProps {
  client: string
  pairingId: string
  /** MCP10: the id of THIS request: a press applies to it alone (a withdrawn card does nothing) */
  requestId?: string
  origins: string[]
  /** The agent's first call needed to act. The box still starts unticked. */
  wantsActions: boolean
  /** Q-SEC (board #1): the person's own message asks for an action or a file, or an action was refused under a read-only lease: the box starts ticked (they still confirm). */
  suggestActions?: boolean
  /** False once the card was answered (or the agent went away): renders as a record. */
  pending: boolean
  /** When answered and a lease exists: what was granted. */
  granted?: { origins: string[]; allowActions: boolean; expiresAt: number; askPerSite?: boolean }
  autoFocus?: boolean
  /** The agent will hand Acira whole tasks (acira_run_task): they run on the person's model. */
  delegatesTask?: boolean
  /**
   * R101 W-ACP: the card is ONE site the agent just asked for under an "ask me each time" permission: a short question (Deny / Allow this site), nothing to fill in.
   * A person's OWN coding agent chosen in the chat never gets this card or the one below: it has no access card at all (the engine's task card is what guards it).
   */
  askSite?: string
}

function normalizeTyped(v: string): string {
  const t = v.trim()
  if (!t) return ''
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`
}

export function LeaseCard(p: LeaseCardProps) {
  const [sites, setSites] = useState<Array<{ origin: string; on: boolean }>>(() => p.origins.map((origin) => ({ origin, on: true })))
  const [typed, setTyped] = useState('')
  const [adding, setAdding] = useState(false)
  const addField = useRef<HTMLInputElement>(null)
  const [actions, setActions] = useState(p.suggestActions === true)
  // R101 W-ACP: "any site it asks for, ask me each time": the way to allow an outside app without typing a site first (on when no site came with the request, off when the agent named one)
  const [anySite, setAnySite] = useState(p.origins.length === 0)
  const [minutes, setMinutes] = useState(30)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [answered, setAnswered] = useState<'allowed' | 'denied' | 'closed' | undefined>()
  useRestoreComposerFocus()

  if (!p.pending || answered) {
    const status = answered ?? (p.granted ? 'allowed' : 'closed')
    return (
      <div className="ap-lease__record" data-status={status} data-testid="lease-record">
        {status === 'allowed' && p.granted
          ? tr("pn.agents.LeaseCard.youAllowedOn", { client: p.client, only: p.granted.allowActions ? 'it may act' : 'read only', join: listFacts([...p.granted.origins.map(siteName), ...(p.granted.askPerSite ? [p.granted.origins.length ? 'any other site you approve when it asks' : 'any site you approve when it asks'] : [])]) })
          : status === 'allowed'
            ? tr("pn.agents.LeaseCard.youAllowed", { client: p.client })
            : status === 'denied'
              ? tr("pn.agents.LeaseCard.youDidNotAllow", { client: p.client })
              : tr("pn.agents.LeaseCard.theRequestFromIsClosed", { client: p.client })}
      </div>
    )
  }

  const chosen = sites.filter((s) => s.on).map((s) => s.origin)
  const needSite = chosen.length === 0 && !anySite
  const addSite = () => {
    const o = normalizeTyped(typed)
    if (!o) return
    setSites((s) => (s.some((x) => x.origin === o) ? s.map((x) => (x.origin === o ? { ...x, on: true } : x)) : [...s, { origin: o, on: true }]))
    setTyped('')
  }

  const answer = async (approve: boolean) => {
    setBusy(true)
    setError(undefined)
    const out = approve
      ? await call('mcp.leaseAnswer', p.askSite ? { pairingId: p.pairingId, ...(p.requestId ? { requestId: p.requestId } : {}), approve: true } : { pairingId: p.pairingId, ...(p.requestId ? { requestId: p.requestId } : {}), approve: true, origins: chosen, allowActions: actions, durationMin: minutes, ...(anySite ? { anySite: true } : {}) })
      : await call('mcp.leaseAnswer', { pairingId: p.pairingId, ...(p.requestId ? { requestId: p.requestId } : {}), approve: false })
    setBusy(false)
    if (!out.ok && out.code === 'unknown_request') {
      // MCP10: the request was withdrawn, expired or answered: the press did nothing; the card ends quietly as a closed record
      setAnswered('closed')
      return
    }
    if (!out.ok) {
      setError(out.code === 'no_origins' ? tr("pn.agents.LeaseCard.pickAtLeastOneSite") : out.code === 'unknown_request' ? tr("pn.agents.LeaseCard.thatRequestIsNoLonger") : out.message)
      return
    }
    setAnswered(approve ? 'allowed' : 'denied')
  }

  const label = DURATIONS.find((d) => d.min === minutes)?.label ?? unitWords(minutes, 'minute')

  if (p.askSite) {
    const name = siteName(p.askSite)
    return (
      <AskCard role="alertdialog" aria-label={tr("pn.agents.LeaseCard.letAnAgentOpen", { name: name })} data-testid="lease-site-card" title={trRich("pn.agents.LeaseCard.wantsToOpen", { client: p.client, name: name })} line={trRich("pn.agents.LeaseCard.youSaidItMayAsk", { name: name })}
        keys={<>
          <Key disabled={busy} onClick={() => void answer(false)}>{tr("permission.block")}</Key>
          <Key kind="main" disabled={busy} busy={busy} autoFocus={p.autoFocus} onClick={() => void answer(true)}>{trRich("pn.agents.LeaseCard.allow", { name: name })}</Key>
        </>}>
        {error && <p className="ac-error" role="alert">{error}</p>}
      </AskCard>
    )
  }

  return (
    <AskCard role="alertdialog" aria-label={tr("pn.agents.LeaseCard.letAnAgentUseYour")} data-testid="lease-card" title={trRich("pn.agents.LeaseCard.wantsToUseYourBrowser", { client: p.client })}
      keys={<>
        <Key disabled={busy} onClick={() => void answer(false)}>{tr("permission.block")}</Key>
        <Key kind="main" disabled={busy || needSite} busy={busy} aria-describedby={needSite ? 'lease-why' : undefined} autoFocus={p.autoFocus} onClick={() => void answer(true)}>{trRich("pn.agents.LeaseCard.allowFor", { label: label })}</Key>
      </>}>
      {/* LSE-1: one sentence; everything else is under "What this allows" (one control type, checkboxes, below) */}
      <details className="ac-well ap-lease__more" data-testid="lease-allows">
        <summary>{tr("pn.agents.LeaseCard.whatThisAllows")}</summary>
        <p className="ap-lease__note">
          {tr("pn.agents.LeaseCard.itWorksInItsOwn")}
        </p>
        {p.delegatesTask && (
          <>
            {/* S2 (SEC-M5): say plainly that this permission lets the agent START tasks, for as long as the permission lasts */}
            <p className="ap-lease__note" data-testid="lease-runs-tasks">
              {tr("pn.agents.LeaseCard.itCanAlsoStartWhole")}
            </p>
            <p className="ap-lease__note" data-testid="lease-quota">
              {tr("pn.agents.LeaseCard.thisAgentHandsAciraWhole")}
            </p>
          </>
        )}
        {/* G2: allowing actions also lets an outside agent make documents; the person sees that here, before ticking */}
        <p className="ap-lease__note ap-lease__files" data-testid="lease-files" data-on={actions || undefined}>{tr("pn.agents.LeaseCard.withActionsAllowedItCan")}</p>
      </details>
      <dl className="ap-lease__grid">
        <dt>{tr("rs.sites")}</dt>
        <dd>
          {sites.length === 0 && !anySite && <span className="ap-muted">{tr("pn.agents.LeaseCard.noneYetAddASite")}</span>}
          {sites.map((s) => (
            <label key={s.origin} className="ap-check">
              <input type="checkbox" checked={s.on} onChange={(e) => setSites((all) => all.map((x) => (x.origin === s.origin ? { ...x, on: e.target.checked } : x)))} />
              <span>
                {siteName(s.origin)}
                {isLocalOrigin(s.origin) && <span className="ap-lease__warn"> {tr("pn.agents.LeaseCard.aLocalAddressAciraBlocks")}</span>}
              </span>
            </label>
          ))}
          {/* R101 W-ACP: no need to know the exact address up front: it can ask for each site as it needs it, and each one is a small question */}
          <label className="ap-check" data-testid="lease-any-site">
            <input type="checkbox" checked={anySite} onChange={(e) => setAnySite(e.target.checked)} />
            <span>{trRich("pn.agents.LeaseCard.anySiteItAsksFor", { span: <span className="ap-lease__asked"> {tr("pn.agents.LeaseCard.iLlBeAskedEach")}</span> })}</span>
          </label>
          {/* 90 §7 review: a quiet "Add a site…" reveals the field in place (shown at once when no site is there yet) */}
          {!(adding || (sites.length === 0 && !anySite)) && <TextButton className="ap-lease__reveal" onClick={() => { setAdding(true); setTimeout(() => addField.current?.focus(), 0) }}>{tr("pn.agents.LeaseCard.addASite")}</TextButton>}
          <span className="ap-lease__add" data-open={adding || (sites.length === 0 && !anySite) || undefined}>
            <input
              ref={addField}
              aria-label={tr("sitelist.addSite")}
              className="ac-quote"
              placeholder="example.com"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addSite()
                }
              }}
            />
            <TextButton onClick={addSite}>{tr("sitelist.add")}</TextButton>
          </span>
        </dd>
        <dt>{tr("bt.s.actions")}</dt>
        <dd>
          <label className="ap-check">
            <input type="checkbox" checked={actions} onChange={(e) => setActions(e.target.checked)} />
            <span>
              {trRich("pn.agents.LeaseCard.allowActionsClickTypeSubmit", { span: p.wantsActions && <span className="ap-lease__asked"> {tr("pn.agents.LeaseCard.itAskedToAct")}</span> })}</span>
          </label>
        </dd>
        <dt>{tr("pn.accounts.AccountForms.for")}</dt>
        <dd>
          <MenuSelect label={tr("pn.agents.LeaseCard.howLong")} value={minutes} options={DURATIONS.map((d) => ({ value: d.min, label: d.label }))} onChange={(v) => setMinutes(Number(v))} />
        </dd>
      </dl>
      {error && <p className="ac-error" role="alert">{error}</p>}
      {/* R101 W-ACP: Allow is never greyed out without saying why */}
      {needSite && <p className="ac-note" id="lease-why" data-testid="lease-why">{tr("pn.agents.LeaseCard.allowNeedsASiteTick")}</p>}
    </AskCard>
  )
}
