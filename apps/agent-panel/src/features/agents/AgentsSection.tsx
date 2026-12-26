// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Connect an agent (F23). Connect rows adapted in idea from BrowserOS claw-app screens/mcp (Connect /
// Disconnect per harness, status polled every 5 s, "restart it once"); Acira adds the exact-file confirm, the
// hashed-token model and leases. Writing another program's config file is a user-confirmed action.
import { HowItWorks } from '../../settings/HowItWorks'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ipc } from '../../ipc/client'
import { goToChat } from '../../state/goToChat'
import './agents.css'
import { ago, call, copyText, EMPTY_STATUS, normalizeStatus, siteName, STATE_TEXT, timeLeft, type ConnectPlanView, type HarnessRow, type McpStatusView, type SkillPlanView } from './model'

import { tr, trRich, listFacts } from '../../ui/tr'
const POLL_MS = 5000
const ROWS: Array<{ id: string; name: string }> = [
  { id: 'claude-code', name: tr("pn.model.CodingAgents.claudeCode") },
  { id: 'claude-desktop', name: tr("pn.agents.AgentsSection.claudeDesktop") },
  { id: 'codex', name: 'Codex' },
  { id: 'cursor', name: 'Cursor' },
  { id: 'vscode', name: tr("pn.agents.AgentsSection.vsCode") },
  { id: 'gemini-cli', name: tr("pn.model.CodingAgents.geminiCli") },
  { id: 'windsurf', name: 'Windsurf' },
  { id: 'zed', name: 'Zed' },
  { id: 'openclaw', name: 'OpenClaw' },
]
/** Less common agents: listed under "More agents" (open by default once one of them is on this computer). */
const MORE_ROWS: Array<{ id: string; name: string }> = [
  { id: 'opencode', name: 'OpenCode' },
  { id: 'antigravity', name: 'Antigravity' },
  { id: 'vscode-insiders', name: tr("pn.agents.AgentsSection.vsCodeInsiders") },
  { id: 'cline', name: 'Cline' },
  { id: 'goose', name: 'Goose' },
  { id: 'kiro', name: 'Kiro' },
  { id: 'roo-code', name: tr("pn.agents.AgentsSection.rooCode") },
  { id: 'amazon-q', name: 'Amazon Q' },
  { id: 'trae', name: 'Trae' },
  { id: 'librechat', name: 'LibreChat' },
  { id: 'witsy', name: 'Witsy' },
  { id: 'enconvo', name: 'Enconvo' },
  { id: 'boltai', name: 'BoltAI' },
  { id: 'tome', name: 'Tome' },
]

type Snippets = { claudeCode: string; codex: string; json: string; byHarness?: Record<string, string>; hint?: string }

export function AgentsSection() {
  const [status, setStatus] = useState<McpStatusView>(EMPTY_STATUS)
  const [loaded, setLoaded] = useState(false)
  const [unreadable, setUnreadable] = useState(false) // FLOW1: the state of agent access could not be read: said in one line (the switch still shows)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | undefined>()
  const [problem, setProblem] = useState<string | undefined>()
  const [plan, setPlan] = useState<ConnectPlanView | undefined>()
  const [skillPlan, setSkillPlan] = useState<SkillPlanView | undefined>()
  const [snippet, setSnippet] = useState<{ title: string; text: string; hint?: string } | undefined>()
  const [now, setNow] = useState(() => Date.now())
  const mounted = useRef(true)

  const refresh = useCallback(async () => {
    const out = await call('mcp.status', { scan: true })
    if (!mounted.current) return
    if (out.ok) setStatus(normalizeStatus(out))
    setUnreadable(!out.ok)
    setLoaded(true)
  }, [])

  useEffect(() => {
    mounted.current = true
    void refresh()
    const poll = setInterval(() => {
      setNow(Date.now())
      void refresh()
    }, POLL_MS)
    return () => {
      mounted.current = false
      clearInterval(poll)
    }
  }, [refresh])

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setProblem(undefined)
    setMessage(undefined)
    try {
      await fn()
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const toggle = (enabled: boolean) =>
    run(async () => {
      const out = await call('mcp.toggle', { enabled })
      if (!out.ok) setProblem(out.message)
      else setStatus(normalizeStatus(out))
      setPlan(undefined)
      setSnippet(undefined)
    })

  const startConnect = (id: string) =>
    run(async () => {
      setSnippet(undefined)
      setSkillPlan(undefined)
      const out = await call<{ plan: ConnectPlanView }>('mcp.connect', { harness: id, step: 'plan' })
      if (!out.ok) setProblem(out.message)
      else setPlan(out.plan)
    })

  /** The Acira skill (instructions) for coding agents: same consent shape as Connect (exact file, exact text, backup). */
  const startSkill = (id: string) =>
    run(async () => {
      setSnippet(undefined)
      setPlan(undefined)
      const out = await call<{ skill: SkillPlanView }>('mcp.connect', { harness: id, step: 'skill_plan' })
      if (!out.ok) setProblem(out.message)
      else setSkillPlan(out.skill)
    })

  const confirmSkill = () =>
    run(async () => {
      if (!skillPlan) return
      const out = await call<{ file: string; restartHint: string }>('mcp.connect', { harness: skillPlan.harness, step: 'skill_write', confirmed: true })
      if (!out.ok) {
        setProblem(out.message)
        return
      }
      setSkillPlan(undefined)
      setMessage(tr("pn.agents.AgentsSection.writtenTo", { file: out.file, restartHint: out.restartHint }))
      await refresh()
    })

  const removeSkill = (id: string, name: string) =>
    run(async () => {
      const out = await call<{ removed: boolean }>('mcp.connect', { harness: id, step: 'skill_remove', confirmed: true })
      if (!out.ok) setProblem(out.message)
      else setMessage(out.removed ? tr("pn.agents.AgentsSection.theAciraSkillWasRemoved", { name: name }) : tr("pn.agents.AgentsSection.thereWasNoAciraSkill", { name: name }))
      await refresh()
    })

  const confirmConnect = () =>
    run(async () => {
      if (!plan) return
      const out = await call<{ file: string; restartHint: string }>('mcp.connect', { harness: plan.harness, step: 'write', confirmed: true })
      if (!out.ok) {
        setProblem(out.message)
        return
      }
      setPlan(undefined)
      setMessage(tr("pn.agents.AgentsSection.writtenTo", { file: out.file, restartHint: out.restartHint }))
      await refresh()
    })

  const disconnect = (id: string, name: string) =>
    run(async () => {
      const out = await call('mcp.connect', { harness: id, step: 'disconnect' })
      if (!out.ok) setProblem(out.message)
      else setMessage(`${name} is disconnected and its access token no longer works.`)
      await refresh()
    })

  const copySnippet = (id: string, name: string) =>
    run(async () => {
      setPlan(undefined)
      const out = await call<{ snippets: Snippets }>('mcp.pair', { client: name })
      if (!out.ok) {
        setProblem(out.message)
        return
      }
      const text = out.snippets.byHarness?.[id] ?? (id === 'claude-code' ? out.snippets.claudeCode : id === 'codex' ? out.snippets.codex : out.snippets.json)
      const copied = await copyText(text)
      setSnippet({ title: `${name}: add this by hand`, text, ...(out.snippets.hint ? { hint: out.snippets.hint } : {}) })
      setMessage(copied ? tr("pn.agents.AgentsSection.copiedTheAccessTokenIn") : tr("pn.agents.AgentsSection.copyItFromTheBox"))
      await refresh()
    })

  const otherSnippet = () =>
    run(async () => {
      setPlan(undefined)
      const out = await call<{ snippets: Snippets }>('mcp.pair', { client: 'Other' })
      if (!out.ok) {
        setProblem(out.message)
        return
      }
      setSnippet({ title: tr("pn.agents.AgentsSection.anyMcpClient"), text: tr("pn.agents.AgentsSection.orAsJsonConfig", { claudeCode: out.snippets.claudeCode, json: out.snippets.json }), ...(out.snippets.hint ? { hint: out.snippets.hint } : {}) })
      setMessage(tr("pn.agents.AgentsSection.copyWhatYouNeedThe"))
      await refresh()
    })

  /** Claude Desktop extension: a .mcpb with the Acira bridge in it (no address, no token inside). Saved through the shell's save dialog. */
  const downloadMcpb = () =>
    run(async () => {
      setPlan(undefined)
      const out = await call<{ mcpb: { fileName: string; base64: string }; restartHint: string }>('mcp.connect', { harness: 'claude-desktop', step: 'mcpb', confirmed: true })
      if (!out.ok) {
        setProblem(out.message)
        return
      }
      const saved = await call<{ canceled?: boolean; path?: string }>('files.saveAs', { suggestedName: out.mcpb.fileName, mediaType: 'application/octet-stream', content: out.mcpb.base64, encoding: 'base64' })
      if (!saved.ok) setProblem(saved.message)
      else if (saved.canceled) setMessage(tr("pn.agents.AgentsSection.nothingWasSaved"))
      else setMessage(`Saved ${out.mcpb.fileName}. ${out.restartHint}`)
      await refresh()
    })

  const rotate = (id: string) =>
    run(async () => {
      const out = await call('mcp.pair', { pairingId: id })
      if (!out.ok) setProblem(out.message)
      else setMessage('A new access token was made. The old one stopped working; reconnect that agent.')
      await refresh()
    })

  const revoke = (id: string) =>
    run(async () => {
      const out = await call('mcp.revoke', { pairingId: id })
      if (!out.ok) setProblem(out.message)
      await refresh()
    })

  if (!loaded) return <p className="ap-muted">{tr("pn.agents.AgentsSection.checkingAgentAccess")}</p>
  if (!ipc().available) return <p className="ap-muted">{tr("pn.agents.AgentsSection.agentAccessIsNotAvailable")}</p>

  const active = status.pairings.filter((p) => !p.revokedAt)
  const rowFor = (id: string): HarnessRow | undefined => status.harnesses.find((h) => h.harness === id)
  const leaseOf = (pairingId: string) => status.leases.find((l) => l.pairingId === pairingId)

  const renderRow = (r: { id: string; name: string }) => {
    const row = rowFor(r.id)
    const state = row?.state ?? 'not_connected'
    const skill = row?.skill
    return (
      <li key={r.id} className="ap-agents__row" data-state={state}>
        <div className="ap-agents__who">
          <strong>{r.name}</strong>
          <span className="ap-muted" data-testid={`state-${r.id}`}>{STATE_TEXT[state]}</span>
          {skill && (skill.state === 'installed' || skill.state === 'outdated') && (
            <span className="ap-muted" data-testid={`skill-${r.id}`}>{skill.state === 'installed' ? tr("pn.agents.AgentsSection.aciraSkillInstalled") : tr("pn.agents.AgentsSection.aciraSkillANewerVersion")}</span>
          )}
        </div>
        <div className="ap-row">
          {state === 'connected' ? (
            <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void disconnect(r.id, r.name)}>{tr("vpn.control.disconnect")}</button>
          ) : (
            <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm ap-btn--primary" disabled={busy} onClick={() => void startConnect(r.id)}>{state === 'stale' ? tr("pn.agents.AgentsSection.reconnect") : tr("vpn.control.connect")}</button>
          )}
          <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void copySnippet(r.id, r.name)}>{tr("pn.agents.AgentsSection.copySnippet")}</button>
          {skill && skill.state === 'installed' && (
            <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void removeSkill(r.id, r.name)}>{tr("pn.agents.AgentsSection.removeAciraSkill")}</button>
          )}
          {skill && skill.state !== 'installed' && (
            <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void startSkill(r.id)}>{skill.state === 'outdated' ? tr("pn.agents.AgentsSection.updateAciraSkill") : tr("pn.agents.AgentsSection.addAciraSkill")}</button>
          )}
          {r.id === 'claude-desktop' && (
            <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void downloadMcpb()}>{tr("pn.agents.AgentsSection.getTheExtensionMcpb")}</button>
          )}
        </div>
      </li>
    )
  }
  const moreInUse = MORE_ROWS.some((r) => {
    const st = rowFor(r.id)?.state
    return st === 'connected' || st === 'stale' || (rowFor(r.id)?.detected === true && st !== 'not_found')
  })

  return (
    <div className="ap-agents" data-testid="agents-section">
      <HowItWorks>
      <p className="ap-agents__lead">
        {tr("pn.agents.AgentsSection.letClaudeCodeClaudeDesktop")}
      </p>
      </HowItWorks>
      <label className="ap-check ap-check--block">
        <input type="checkbox" checked={status.running} disabled={busy} onChange={(e) => void toggle(e.target.checked)} />
        <span>
          <strong>{tr("pn.agents.AgentsSection.letOtherAppsConnectTo")}</strong>
          <br />
          <span className="ap-muted">{tr("pn.agents.AgentsSection.onlyProgramsOnThisComputer")}</span>
        </span>
      </label>
      {unreadable && !problem && <p className="ap-agents__problem" role="alert" data-testid="agents-unreadable">{tr("pn.agents.AgentsSection.statusUnreadable")}</p>}
      {problem && <p className="ap-agents__problem" role="alert">{problem}</p>}
      {message && <p className="ap-agents__note" role="status">{message}</p>}

      {status.running && (
        <>
          <div className="ap-agents__endpoint">
            <span className="ap-muted">{tr("acirasidebar.address")}</span>
            <code>{status.endpoint}</code>
            <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={() => void copyText(status.endpoint ?? '')}>{tr("error.copy")}</button>
          </div>
          {status.discoveryFile && (
            <div className="ap-agents__endpoint">
              <span className="ap-muted">{tr("pn.agents.AgentsSection.discoveryFile")}</span>
              <code>{status.discoveryFile}</code>
              <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={() => void copyText(status.discoveryFile ?? '')}>{tr("error.copy")}</button>
            </div>
          )}

          <ul className="ap-agents__rows" aria-label={tr("pn.agents.AgentsSection.agents")}>
            {ROWS.map(renderRow)}
            <li className="ap-agents__row">
              <div className="ap-agents__who">
                <strong>{tr("pn.agents.AgentsSection.otherAgent")}</strong>
                <span className="ap-muted">{tr("pn.agents.AgentsSection.anyClientThatSpeaksMcp")}</span>
              </div>
              <div className="ap-row">
                <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void otherSnippet()}>{tr("pn.agents.AgentsSection.copySnippet")}</button>
              </div>
            </li>
          </ul>

          <details className="ap-agents__more" open={moreInUse} data-testid="more-agents">
            <summary>{trRich("pn.agents.AgentsSection.moreAgents2", { count: MORE_ROWS.length })}</summary>
            <ul className="ap-agents__rows" aria-label={tr("pn.agents.AgentsSection.moreAgents")}>
              {MORE_ROWS.map(renderRow)}
            </ul>
          </details>

          {plan && (
            <section className="ap-card ap-agents__confirm" aria-label={tr("pn.agents.AgentsSection.connect", { name: plan.name })} data-testid="connect-plan">
              <div className="ap-card__head"><h3>{trRich("pn.agents.AgentsSection.addAciraTo", { name: plan.name })}</h3></div>
              {plan.blocked ? (
                <p className="ap-agents__problem">{plan.blocked}</p>
              ) : (
                <>
                  <p className="ap-agents__small">
                    {trRich("pn.agents.AgentsSection.aciraWillThisFileAdding", { create: plan.fileExists ? 'change' : 'create', code: <code>acira</code> })}</p>
                  <code className="ap-agents__file">{plan.file}</code>
                  <pre className="ap-agents__entry" aria-label={tr("pn.agents.AgentsSection.entryToWrite")}>{plan.entryText}</pre>
                  <p className="ap-agents__small">
                    {plan.existingEntry ? tr("pn.agents.AgentsSection.anEntryNamedAciraAlready") : ''}
                    {plan.fileExists ? tr("pn.agents.AgentsSection.aBackupOfTheCurrent") : ''}
                    {plan.rewritesFormatting ? tr("pn.agents.AgentsSection.theFileHasCommentsThey") : ''}
                    {plan.kind === 'bridge' ? tr("pn.agents.AgentsSection.aNewAccessTokenIs2") : tr("pn.agents.AgentsSection.aNewAccessTokenIs")}
                    {plan.keepsAddressCurrent ? tr("pn.agents.AgentsSection.ifAciraSLocalPort") : ''}
                  </p>
                  <p className="ap-agents__small ap-muted">{plan.disclosure}</p>
                  {plan.note && <p className="ap-agents__small ap-muted" data-testid="connect-note">{plan.note}</p>}
                </>
              )}
              <div className="ap-card__foot">
                <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => setPlan(undefined)}>{tr("dialog.cancel")}</button>
                {!plan.blocked && (
                  <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={busy} onClick={() => void confirmConnect()}>{tr("pn.agents.AgentsSection.writeToTheFile")}</button>
                )}
              </div>
            </section>
          )}

          {skillPlan && (
            <section className="ap-card ap-agents__confirm" aria-label={tr("pn.agents.AgentsSection.addTheAciraSkillTo", { name: skillPlan.name })} data-testid="skill-plan">
              <div className="ap-card__head"><h3>{trRich("pn.agents.AgentsSection.theAciraSkill", { Add: skillPlan.state === 'outdated' ? 'Update' : 'Add', to: skillPlan.state === 'outdated' ? 'in' : 'to', name: skillPlan.name })}</h3></div>
              {skillPlan.blocked ? (
                <p className="ap-agents__problem">{skillPlan.blocked}</p>
              ) : (
                <p className="ap-agents__small">
                  {trRich("pn.agents.AgentsSection.aciraWillThisFile", { create: skillPlan.fileExists ? 'change' : 'create', is: skillPlan.kind === 'instructions' ? ', adding or replacing one marked block and leaving the rest as it is' : '' })}</p>
              )}
              <code className="ap-agents__file">{skillPlan.file}</code>
              <pre className="ap-agents__entry" aria-label={tr("pn.agents.AgentsSection.textToWrite")}>{skillPlan.text}</pre>
              {!skillPlan.blocked && (
                <p className="ap-agents__small">
                  {skillPlan.fileExists ? tr("pn.agents.AgentsSection.aBackupOfTheCurrent") : ''}
                  {skillPlan.restartHint}
                </p>
              )}
              <p className="ap-agents__small ap-muted">{skillPlan.disclosure}</p>
              <div className="ap-card__foot">
                <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => setSkillPlan(undefined)}>{tr("dialog.cancel")}</button>
                {!skillPlan.blocked && (
                  <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={busy} onClick={() => void confirmSkill()}>{tr("pn.agents.AgentsSection.writeToTheFile")}</button>
                )}
              </div>
            </section>
          )}

          {snippet && (
            <section className="ap-card" aria-label={snippet.title} data-testid="snippet">
              <div className="ap-card__head"><h3>{snippet.title}</h3></div>
              <pre className="ap-agents__entry">{snippet.text}</pre>
              <p className="ap-agents__small ap-muted">{tr("pn.agents.AgentsSection.theAccessTokenSitsIn")}</p>
              {snippet.hint && <p className="ap-agents__small ap-muted" data-testid="snippet-hint">{snippet.hint}</p>}
              <div className="ap-card__foot">
                <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={() => setSnippet(undefined)}>{tr("usage.hide")}</button>
              </div>
            </section>
          )}

          <h4 className="ap-agents__h">{tr("pn.agents.AgentsSection.activeSessions")}</h4>
          {status.sessions.length === 0 ? (
            <p className="ap-muted ap-agents__small">{tr("pn.agents.AgentsSection.noAgentIsConnectedRight")}</p>
          ) : (
            <ul className="ap-agents__list" aria-label={tr("pn.agents.AgentsSection.activeSessions")}>
              {status.sessions.map((s) => {
                const lease = leaseOf(s.pairingId)
                return (
                  <li key={s.sessionId} className="ap-agents__item">
                    <div className="ap-agents__who">
                      <strong>{s.client}</strong>
                      <span className="ap-muted">
                        {trRich("pn.agents.AgentsSection.active", { permission: s.stopped ? tr("pn.agents.AgentsSection.stoppedByYou") : lease ? `${lease.allowActions ? tr("pn.agents.AgentsSection.mayAct") : tr("setup.care.readOnly")} on ${listFacts(lease.origins.map(siteName))} · ${timeLeft(lease.expiresAt, now)}` : tr("pn.agents.AgentsSection.waitingForYourPermission"), now: ago(s.lastActivityAt, now) })}</span>
                    </div>
                    {s.chatId && <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={() => goToChat(s.chatId!)}>{tr("al.openChat")}</button>}
                  </li>
                )
              })}
            </ul>
          )}

          <h4 className="ap-agents__h">{tr("pn.agents.AgentsSection.accessTokens")}</h4>
          {active.length === 0 ? (
            <p className="ap-muted ap-agents__small">{tr("pn.agents.AgentsSection.noneYet")}</p>
          ) : (
            <ul className="ap-agents__list" aria-label={tr("pn.agents.AgentsSection.accessTokens")}>
              {active.map((p) => (
                <li key={p.id} className="ap-agents__item">
                  <div className="ap-agents__who">
                    <strong>{p.client}</strong>
                    <span className="ap-muted">{trRich("pn.agents.AgentsSection.madeLastUsed", { now: ago(p.createdAt, now), now2: ago(p.lastUsedAt, now) })}</span>
                  </div>
                  <div className="ap-row">
                    <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void rotate(p.id)}>{tr("pn.agents.AgentsSection.newToken")}</button>
                    <button type="button" className="ap-btn acira-button acira-button-quiet acira-button-danger ap-btn--sm ap-btn--stop" disabled={busy} onClick={() => void revoke(p.id)}>{tr("pn.agents.AgentsSection.removeAccess")}</button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <p className="ap-agents__small ap-muted">{tr("pn.agents.AgentsSection.theAgentSOwnProvider")}</p>
        </>
      )}
    </div>
  )
}
