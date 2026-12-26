// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Passwords & cards > Bitwarden: use the Bitwarden vault you already have, without exporting it. The browser drives YOUR Bitwarden CLI
// (bw, or Agent Access). You unlock in your own terminal and paste the session key; Acira never asks for your master password. The key is sent to the
// browser once and cleared from this box at once. This panel never receives a login, a 2FA key or the key back: only the connection state and masked rows.
import { useCallback, useEffect, useRef, useState } from 'react'
import { ipc } from '../../ipc/client'
import {
  BITWARDEN_AAC_HELP,
  BITWARDEN_PROMISE,
  BITWARDEN_SESSION_HELP,
  BITWARDEN_SETUP_STEPS,
  describeBitwarden,
  normalizeBitwardenStatus,
  normalizeCopyResult,
  siteOrigin,
  type BitwardenStatus,
} from './bitwarden-model'

import { tr } from '../../ui/tr'
const errorText = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback)

type Busy = 'check' | 'connect' | 'aac' | 'disconnect' | 'copy'

export function BitwardenSection() {
  const [status, setStatus] = useState<BitwardenStatus | undefined>()
  const [unavailable, setUnavailable] = useState(false)
  const [session, setSession] = useState('')
  const [token, setToken] = useState('')
  const [site, setSite] = useState('')
  const [busy, setBusy] = useState<Busy | undefined>()
  const [notice, setNotice] = useState<string | undefined>()
  const [problem, setProblem] = useState<string | undefined>()
  const alive = useRef(true)

  const ask = useCallback(async (payload: Record<string, unknown>) => ipc().invoke('vault.bitwarden', payload), [])

  useEffect(() => {
    alive.current = true
    ask({ action: 'status' })
      .then((reply) => { if (alive.current) setStatus(normalizeBitwardenStatus(reply)) })
      .catch(() => { if (alive.current) setUnavailable(true) })
    return () => { alive.current = false }
  }, [ask])

  const run = async (kind: Busy, payload: Record<string, unknown>, done: (reply: unknown) => void, fallback: string) => {
    setBusy(kind)
    setProblem(undefined)
    setNotice(undefined)
    try {
      const reply = await ask(payload)
      if (!alive.current) return
      done(reply)
    } catch (error) {
      if (alive.current) setProblem(errorText(error, fallback))
    } finally {
      if (alive.current) setBusy(undefined)
    }
  }

  const check = () => void run('check', { action: 'status', refresh: true }, (reply) => setStatus(normalizeBitwardenStatus(reply)), tr("pn.vault.BitwardenSection.bitwardenCouldNotBeChecked"))

  const connect = () => {
    const key = session
    setSession('') // the key leaves this box (and this component’s state) the moment it is sent
    if (!key.trim()) return
    void run('connect', { action: 'connect', session: key }, (reply) => { setStatus(normalizeBitwardenStatus(reply)); setNotice(tr("pn.vault.BitwardenSection.connectedTheKeyIsKept")) }, tr("pn.vault.BitwardenSection.bitwardenDidNotAcceptThat"))
  }

  const connectAgentAccess = () => {
    const pairing = token.trim()
    setToken('')
    void run('aac', { action: 'connect', aac: true, ...(pairing ? { token: pairing } : {}) }, (reply) => { setStatus(normalizeBitwardenStatus(reply)); setNotice(tr("pn.vault.BitwardenSection.connectedThroughAgentAccess")) }, tr("pn.vault.BitwardenSection.agentAccessCouldNotBe"))
  }

  const disconnect = (lock: boolean) =>
    void run('disconnect', { action: 'disconnect', ...(lock ? { lock: true } : {}) }, (reply) => { setStatus(normalizeBitwardenStatus(reply)); setNotice(lock ? tr("pn.vault.BitwardenSection.disconnectedAndBitwardenWasLocked") : tr("pn.vault.BitwardenSection.disconnectedAciraForgotTheKey")) }, tr("pn.vault.BitwardenSection.bitwardenCouldNotBeDisconnected"))

  const copy = () => {
    const origin = siteOrigin(site)
    if (!origin) { setProblem(tr("pn.vault.BitwardenSection.enterTheSiteAsHttps")); setNotice(undefined); return }
    void run(
      'copy',
      { action: 'copy', url: origin },
      (reply) => {
        const result = normalizeCopyResult(reply, origin)
        setNotice(tr("pn.vault.BitwardenSection.copiedTheLoginForInto", { origin: result.origin, usernameMasked: result.usernameMasked ? ` (${result.usernameMasked})` : '', key: result.hasTotp ? ', with its 2FA key' : '' }))
        setSite('')
      },
      tr("pn.vault.BitwardenSection.thatLoginCouldNotBe"),
    )
  }

  if (unavailable) {
    return (
      <section className="ap-bw" aria-label={tr("pn.vault.BitwardenSection.bitwarden")} data-testid="bitwarden-section">
        <strong>{tr("pn.vault.BitwardenSection.bitwarden")}</strong>
        <p className="ap-muted ap-vault__small">{tr("pn.vault.BitwardenSection.connectingBitwardenIsNotAvailable")}</p>
      </section>
    )
  }
  if (!status) {
    return (
      <section className="ap-bw" aria-label={tr("pn.vault.BitwardenSection.bitwarden")} data-testid="bitwarden-section">
        <strong>{tr("pn.vault.BitwardenSection.bitwarden")}</strong>
        <p className="ap-muted ap-vault__small">{tr("pn.vault.BitwardenSection.checkingForTheBitwardenCommand")}</p>
      </section>
    )
  }

  const line = describeBitwarden(status)
  const bwReady = status.bw.found && !status.bw.needsNative
  const aacReady = status.aac.found && !status.aac.needsNative
  const none = !bwReady && !aacReady
  const agent = status.cli === 'aac'

  return (
    <section className="ap-bw" aria-label={tr("pn.vault.BitwardenSection.bitwarden")} data-testid="bitwarden-section">
      <div className="ap-bw__head">
        <strong>{tr("pn.vault.BitwardenSection.bitwarden")}</strong>
        <span className={line.connected ? 'ap-vault__badge ap-vault__badge--on' : 'ap-vault__badge'} data-testid="bitwarden-state">{line.stateText}</span>
        <span className="ap-muted ap-vault__small" data-testid="bitwarden-cli">{line.cliText}</span>
      </div>
      <p className="ap-muted ap-vault__small" data-testid="bitwarden-promise">{BITWARDEN_PROMISE}</p>

      {none && (
        <div className="ap-card" data-testid="bitwarden-setup">
          <strong>{tr("pn.vault.BitwardenSection.setUpBitwarden")}</strong>
          {status.hint && <p className="ap-muted ap-vault__small">{status.hint}</p>}
          <ol className="ap-bw__steps">
            {BITWARDEN_SETUP_STEPS.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <div className="ap-row">
            <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" disabled={busy === 'check'} onClick={check}>
              {tr("setup.default.checkAgain")}
            </button>
          </div>
        </div>
      )}

      {!none && !line.connected && (
        <>
          {bwReady && (
            <form className="ap-bw__form" onSubmit={(event) => { event.preventDefault(); connect() }}>
              <label className="ap-field">
                <span>{tr("pn.vault.BitwardenSection.sessionKey")}</span>
                <input type="password" name="bitwarden-session" autoComplete="off" spellCheck={false} value={session} placeholder={tr("pn.vault.BitwardenSection.pasteTheOutputOfBw")} onChange={(event) => setSession(event.target.value)} />
              </label>
              <p className="ap-muted ap-vault__small">{BITWARDEN_SESSION_HELP}</p>
              {status.state === 'unauthenticated' && <p className="ap-muted ap-vault__small">{tr("pn.vault.BitwardenSection.youAreNotLoggedIn")}</p>}
              <div className="ap-row">
                <button type="submit" className="ap-btn acira-button acira-button-primary ap-btn--primary ap-btn--sm" disabled={!session.trim() || busy === 'connect'}>
                  {busy === 'connect' ? 'Connecting...' : tr("vpn.control.connect")}
                </button>
                <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" disabled={busy === 'check'} onClick={check}>
                  {tr("setup.default.checkAgain")}
                </button>
              </div>
            </form>
          )}
          {aacReady && (
            <form className="ap-bw__form" onSubmit={(event) => { event.preventDefault(); connectAgentAccess() }}>
              <label className="ap-field">
                <span>{tr("pn.vault.BitwardenSection.agentAccessPairingTokenOptional")}</span>
                <input type="password" name="bitwarden-aac-token" autoComplete="off" spellCheck={false} value={token} onChange={(event) => setToken(event.target.value)} />
              </label>
              <p className="ap-muted ap-vault__small">{BITWARDEN_AAC_HELP}</p>
              <div className="ap-row">
                <button type="submit" className="ap-btn acira-button acira-button-secondary ap-btn--sm" disabled={busy === 'aac'}>
                  {busy === 'aac' ? 'Connecting...' : tr("pn.vault.BitwardenSection.connectAgentAccess")}
                </button>
              </div>
            </form>
          )}
        </>
      )}

      {line.connected && (
        <>
          <div className="ap-row">
            <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" disabled={busy === 'disconnect'} onClick={() => disconnect(false)}>
              {tr("vpn.control.disconnect")}
            </button>
            {!agent && (
              <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" disabled={busy === 'disconnect'} onClick={() => disconnect(true)}>
                {tr("pn.vault.BitwardenSection.disconnectAndLockBitwarden")}
              </button>
            )}
          </div>
          <form className="ap-bw__form" onSubmit={(event) => { event.preventDefault(); copy() }}>
            <label className="ap-field">
              <span>{tr("pn.vault.BitwardenSection.copyThisSiteSLogin")}</span>
              <input type="text" name="bitwarden-copy-site" autoComplete="off" spellCheck={false} value={site} placeholder="https://example.com" onChange={(event) => setSite(event.target.value)} />
            </label>
            <p className="ap-muted ap-vault__small">{tr("pn.vault.BitwardenSection.optionalWindowsHelloConfirmsSaving")}</p>
            <div className="ap-row">
              <button type="submit" className="ap-btn acira-button acira-button-secondary ap-btn--sm" disabled={!site.trim() || busy === 'copy'}>
                {busy === 'copy' ? tr("pn.import.ImportSection.waitingForWindowsHello") : tr("pn.vault.BitwardenSection.copyIntoAciraVault")}
              </button>
            </div>
          </form>
        </>
      )}

      {status.state === 'error' && status.message && <p className="ap-vault__problem" role="alert">{status.message}</p>}
      {notice && <p className="ap-muted ap-vault__small" role="status">{notice}</p>}
      {problem && <p className="ap-vault__problem" role="alert">{problem}</p>}
    </section>
  )
}
