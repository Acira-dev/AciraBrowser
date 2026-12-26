// SPDX-License-Identifier: AGPL-3.0-only
// Integrations > "Chat with Acira from your phone": Telegram, Slack, Discord. You make the bot, paste its token, pair with a one-time code shown here,
// then open a remote-control window. Only the paired account in a one-to-one chat is ever obeyed; everyone else is ignored without an answer. Approve,
// Deny and Stop work from the chat. It works ONLY while Acira is running on this computer, and the chat text passes through the platform's servers.
import { useEffect, useState } from 'react'
import { call } from '../agents/model'
import { stateText, WINDOW_CHOICES, type ChannelView } from './model'
import { Note, Problem, useAct } from './shared'

import { tr, trRich } from '../../ui/tr'
import { inWords, spanWords } from '../../ui/units'
const POLL_MS = 2000

export function ChannelsGroup({ channels, onChanged }: { channels: ChannelView[]; onChanged(): void | Promise<void> }) {
  return (
    <div className="ap-int__cards" data-testid="channels-group">
      <p className="ap-int__small ap-muted">{tr("pn.integrations.ChannelsGroup.worksOnlyWhileAciraIs")}</p>
      {channels.map((c) => (
        <ChannelCard key={c.platform} c={c} onChanged={onChanged} />
      ))}
    </div>
  )
}

interface Pairing {
  code: string
  expiresAt: number
  deepLink?: string
}

function ChannelCard({ c, onChanged }: { c: ChannelView; onChanged(): void | Promise<void> }) {
  const { busy, problem, note, act, fail, say } = useAct()
  const [botToken, setBotToken] = useState('')
  const [appToken, setAppToken] = useState('')
  const [hours, setHours] = useState<0 | 1 | 8 | 24>(8)
  const [pairing, setPairing] = useState<Pairing | undefined>()
  const [showSetup, setShowSetup] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  // The code lives only here, only while the pairing window is open; it is never read back from main.
  useEffect(() => {
    if (c.state !== 'pairing') setPairing(undefined)
  }, [c.state])

  useEffect(() => {
    if (c.state !== 'pairing' && c.state !== 'on') return
    const t = setInterval(() => {
      setNow(Date.now())
      void onChanged()
    }, POLL_MS)
    return () => clearInterval(t)
  }, [c.state, onChanged])

  const run = (action: string, extra: Record<string, unknown> = {}, ok?: string) =>
    act(async () => {
      const out = await call('integrations.channel', { action, platform: c.platform, ...extra })
      if (!out.ok) return fail(out.message)
      if (ok) say(ok)
      await onChanged()
    })

  const connect = () =>
    act(async () => {
      const out = await call('integrations.channel', { action: 'connect', platform: c.platform, botToken, ...(c.platform === 'slack' ? { appToken } : {}) })
      if (!out.ok) return fail(out.message)
      setBotToken('')
      setAppToken('')
      await onChanged()
    })

  const pair = () =>
    act(async () => {
      const out = await call<{ pairing: Pairing }>('integrations.channel', { action: 'pair', platform: c.platform })
      if (!out.ok) return fail(out.message)
      setPairing(out.pairing)
      await onChanged()
    })

  const activeText = c.state === 'on' ? (c.activeUntil === 'until_off' ? tr("pn.integrations.ChannelsGroup.untilOff") : typeof c.activeUntil === 'number' ? tr("pn.integrations.ChannelsGroup.closes", { when: inWords(c.activeUntil - now) }) : '') : ''

  return (
    <section className="ap-int__card" aria-label={c.name} data-state={c.state}>
      <div className="ap-int__head">
        <div className="ap-int__who">
          <strong>{c.name}</strong>
          <span className="ap-int__small ap-muted">
            {stateText[c.state]}
            {c.botName ? ` · bot ${c.botName}` : ''}
            {c.paired ? tr("pn.integrations.ChannelsGroup.pairedWith", { account: c.paired.name ?? 'one account' }) : ''}
            {activeText ? ` · ${activeText}` : ''}
          </span>
        </div>
        {c.state === 'on' && <span className="ap-pill" data-decision="allow">{tr("usage.on")}</span>}
      </div>
      <Problem text={problem ?? c.problem} />
      <Note text={note} />
      {c.secretsInMemoryOnly && <p className="ap-int__small ap-muted">{tr("pn.integrations.ChannelsGroup.noSecureStorageHereThe")}</p>}

      {!c.connected ? (
        <div className="ap-int__form">
          <button type="button" className="ap-int__link" aria-expanded={showSetup} onClick={() => setShowSetup(!showSetup)}>{tr("pn.integrations.ChannelsGroup.howToMakeTheBot")}</button>
          {showSetup && (
            <ol className="ap-int__steps">
              {c.setup.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
          )}
          <label className="ap-field">
            <span>{c.platform === 'slack' ? tr("pn.integrations.ChannelsGroup.botTokenXoxb") : tr("pn.integrations.ChannelsGroup.botToken")}</span>
            <input type="password" autoComplete="off" spellCheck={false} value={botToken} onChange={(e) => setBotToken(e.target.value)} />
          </label>
          {c.platform === 'slack' && (
            <label className="ap-field">
              <span>{tr("pn.integrations.ChannelsGroup.appLevelTokenXapp")}</span>
              <input type="password" autoComplete="off" spellCheck={false} value={appToken} onChange={(e) => setAppToken(e.target.value)} />
            </label>
          )}
          <p className="ap-int__small ap-muted">{trRich("pn.integrations.ChannelsGroup.keptEncryptedOnThisComputer", { name: c.name })}</p>
          <div className="ap-row">
            <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm ap-btn--primary" disabled={busy || !botToken.trim() || (c.platform === 'slack' && !appToken.trim())} onClick={() => void connect()}>{trRich("pn.agents.AgentsSection.connect", { name: c.name })}</button>
          </div>
        </div>
      ) : (
        <>
          {!c.paired && (
            <div className="ap-int__form">
              {c.state === 'pairing' && pairing ? (
                <div className="ap-int__pair" data-testid="pairing-code">
                  <p className="ap-int__small">{trRich("pn.integrations.ChannelsGroup.sendThisCodeToYour", { bot: c.botName ?? 'the bot', in: spanWords(pairing.expiresAt - now) })}</p>
                  <p className="ap-int__code" aria-label={tr("pn.integrations.ChannelsGroup.pairingCode")}>{pairing.code}</p>
                  <p className="ap-int__small ap-muted">{trRich("pn.integrations.ChannelsGroup.type", { code: <code>/pair {pairing.code}</code>, null: pairing.deepLink ? <> {trRich("pn.integrations.ChannelsGroup.orOpenInTelegram", { a: <a href={pairing.deepLink} target="_blank" rel="noreferrer noopener">{tr("pn.integrations.ChannelsGroup.thisLink")}</a> })}</> : null })}</p>
                  <div className="ap-row">
                    <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void run('cancelPair')}>{tr("pn.integrations.ChannelsGroup.cancelPairing")}</button>
                  </div>
                </div>
              ) : c.state === 'pairing' ? (
                <div className="ap-row">
                  <span className="ap-int__small ap-muted">{tr("pn.integrations.ChannelsGroup.aPairingIsOpenBut")}</span>
                  <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void run('cancelPair')}>{tr("pn.integrations.ChannelsGroup.cancelIt")}</button>
                </div>
              ) : (
                <div className="ap-row">
                  <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm ap-btn--primary" disabled={busy} onClick={() => void pair()}>{tr("pn.integrations.ChannelsGroup.pairMyAccount")}</button>
                  <span className="ap-int__small ap-muted">{tr("pn.integrations.ChannelsGroup.onlyTheAccountThatSends")}</span>
                </div>
              )}
            </div>
          )}

          {c.paired && (
            <div className="ap-int__form">
              {c.state === 'on' ? (
                <div className="ap-row">
                  <button type="button" className="ap-btn acira-button acira-button-quiet acira-button-danger ap-btn--sm ap-btn--stop" disabled={busy} onClick={() => void run('deactivate', {}, tr("pn.integrations.ChannelsGroup.remoteControlIsOff"))}>{tr("pn.integrations.ChannelsGroup.turnRemoteControlOff")}</button>
                  <span className="ap-int__small ap-muted">{tr("pn.integrations.ChannelsGroup.approveDenyAndStopWork")}</span>
                </div>
              ) : (
                <div className="ap-row">
                  <label className="ap-field ap-int__inline">
                    <span>{tr("pn.integrations.ChannelsGroup.turnOnFor")}</span>
                    <select value={hours} onChange={(e) => setHours(Number(e.target.value) as 0 | 1 | 8 | 24)} aria-label={tr("pn.integrations.ChannelsGroup.remoteControlWindow")}>
                      {WINDOW_CHOICES.map((w) => (
                        <option key={w.hours} value={w.hours}>{w.label}</option>
                      ))}
                    </select>
                  </label>
                  <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm ap-btn--primary" disabled={busy} onClick={() => void run('activate', { hours })}>{tr("pn.integrations.ChannelsGroup.turnRemoteControlOn")}</button>
                </div>
              )}
              <label className="ap-check">
                <input type="checkbox" checked={c.options.screenshots} disabled={busy} aria-label={tr("pn.integrations.ChannelsGroup.includeAScreenshotWithApproval2")} onChange={(e) => void run('options', { screenshots: e.target.checked })} />
                <span>
                  {trRich("pn.integrations.ChannelsGroup.includeAScreenshotWithApproval", { span: <span className="ap-muted"> {trRich("pn.integrations.ChannelsGroup.thePageCanShowPrivate", { name: c.name })}</span> })}</span>
              </label>
              <div className="ap-row">
                <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void run('test', {}, tr("pn.integrations.ChannelsGroup.aTestMessageWasSent"))}>{tr("pn.integrations.ChannelsGroup.sendATestMessage")}</button>
                <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void run('unpair', {}, tr("pn.integrations.ChannelsGroup.unpairedNobodyCanCommandAcira"))}>{tr("pn.integrations.ChannelsGroup.unpair")}</button>
              </div>
            </div>
          )}
          <div className="ap-row">
            <button type="button" className="ap-btn acira-button acira-button-quiet acira-button-danger ap-btn--sm ap-btn--stop" disabled={busy} onClick={() => void run('disconnect', {}, `${c.name} is disconnected and the bot token was forgotten.`)}>{trRich("pn.integrations.ChannelsGroup.disconnect", { name: c.name })}</button>
          </div>
        </>
      )}
    </section>
  )
}
