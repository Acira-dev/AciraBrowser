// SPDX-License-Identifier: AGPL-3.0-only
// 2FA keys per saved login (Settings > Passwords & cards): which logins have one, add one (paste the setup key or otpauth:// link, or scan its QR code from
// an image file or a screenshot on the clipboard), remove it. The key goes IN to the browser and never comes back: this panel only ever sees
// {digits, period, algorithm, issuer} and a one-shot scan token. Windows Hello confirms saving a key.
import { useState } from 'react'
import type { VaultItemMeta } from '@contracts'
import { ipc } from '../../ipc/client'
import { loginRowLabel, NICKNAME_HELP, normalizeScan, normalizeTotpResult, TOTP_DISCLOSURE, TOTP_PASTE_HELP, type TotpScan } from './model'

import { tr, trRich } from '../../ui/tr'
const errorText = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback)

type Mode = 'idle' | 'adding' | 'naming'

export function TotpRow({ login, onChanged }: { login: VaultItemMeta; onChanged: (itemId: string, hasTotp: boolean) => void }) {
  const [mode, setMode] = useState<Mode>('idle')
  const [text, setText] = useState('')
  const [scan, setScan] = useState<TotpScan | undefined>()
  const [busy, setBusy] = useState<string | undefined>()
  const [status, setStatus] = useState<string | undefined>()
  const [problem, setProblem] = useState<string | undefined>()
  const has = login.hasTotp === true
  // VAU-2: an optional nickname ("Work") so two accounts on one site can be told apart, here and in the chat.
  const [nickname, setNickname] = useState(login.nickname ?? '')
  const [nick, setNick] = useState('')

  const reset = () => {
    setMode('idle')
    setText('')
    setScan(undefined)
    setProblem(undefined)
  }

  const save = async (payload: { input?: string; token?: string }) => {
    setBusy('save')
    setProblem(undefined)
    try {
      const result = normalizeTotpResult(await ipc().invoke('vault.totp', { action: 'set', itemId: login.itemId, ...payload }))
      onChanged(login.itemId, true)
      setStatus(tr("pn.vault.TotpControls.2faKeySavedDigitsEvery", { digits: result.digits, period: result.period }))
      reset()
    } catch (error) {
      setProblem(errorText(error, tr("pn.vault.TotpControls.the2faKeyCouldNot2")))
    } finally {
      setBusy(undefined)
    }
  }

  const remove = async () => {
    setBusy('remove')
    setProblem(undefined)
    try {
      await ipc().invoke('vault.totp', { action: 'remove', itemId: login.itemId })
      onChanged(login.itemId, false)
      setStatus(tr("pn.vault.TotpControls.2faKeyRemoved"))
    } catch (error) {
      setProblem(errorText(error, tr("pn.vault.TotpControls.the2faKeyCouldNot")))
    } finally {
      setBusy(undefined)
    }
  }

  // SEC-V9: the last five passwords of a login are kept; "Restore previous" puts the previous one back (one Windows Hello).
  const restore = async () => {
    setBusy('restore')
    setProblem(undefined)
    try {
      await ipc().invoke('vault.item', { action: 'restorePrevious', itemId: login.itemId })
      setStatus(tr("pn.vault.TotpControls.thePreviousPasswordIsBack"))
    } catch (error) {
      setProblem(errorText(error, tr("pn.vault.TotpControls.thePreviousPasswordCouldNot")))
    } finally {
      setBusy(undefined)
    }
  }

  const saveNickname = async () => {
    setBusy('nickname')
    setProblem(undefined)
    try {
      const result = await ipc().invoke('vault.item', { action: 'nickname', itemId: login.itemId, nickname: nick.trim() })
      const saved = result && typeof result === 'object' && typeof (result as { nickname?: unknown }).nickname === 'string' ? (result as { nickname: string }).nickname : nick.trim()
      setNickname(saved)
      setStatus(saved ? tr("pn.vault.TotpControls.nicknameSaved", { saved: saved }) : tr("pn.vault.TotpControls.nicknameRemoved"))
      setMode('idle')
    } catch (error) {
      setProblem(errorText(error, tr("pn.vault.TotpControls.theNicknameCouldNotBe")))
    } finally {
      setBusy(undefined)
    }
  }

  const scanQr = async (source: 'file' | 'clipboard') => {
    setBusy('scan')
    setProblem(undefined)
    setScan(undefined)
    try {
      const found = normalizeScan(await ipc().invoke('vault.totp', { action: 'scan', source }))
      if (found) setScan(found)
    } catch (error) {
      setProblem(errorText(error, tr("pn.vault.TotpControls.thatQrCodeCouldNot")))
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <li className="ap-vault__totp" data-testid={`totp-${login.itemId}`}>
      <div className="ap-vault__totp-line">
        <span className="ap-vault__totp-who">{loginRowLabel({ ...login, ...(nickname ? { nickname } : { nickname: undefined }) })}</span>
        <span className={has ? 'ap-vault__badge ap-vault__badge--on' : 'ap-vault__badge'}>{has ? tr("pn.vault.TotpControls.2faKeySaved") : tr("pn.vault.TotpControls.no2faKey")}</span>
        {mode === 'idle' && (
          <span className="ap-vault__totp-actions">
            <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={() => { setMode('adding'); setStatus(undefined) }}>
              {has ? tr("pn.vault.TotpControls.replace2faKey") : tr("pn.vault.TotpControls.add2faKey")}
            </button>
            {has && (
              <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy === 'remove'} onClick={() => void remove()}>
                {tr("pn.vault.TotpControls.remove2faKey")}
              </button>
            )}
            <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={() => { setNick(nickname); setMode('naming'); setStatus(undefined); setProblem(undefined) }}>
              {nickname ? tr("pn.vault.TotpControls.changeNickname") : tr("pn.vault.TotpControls.addNickname")}
            </button>
            {(login.historyCount ?? 0) > 0 && (
              <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy === 'restore'} onClick={() => void restore()}>
                {busy === 'restore' ? tr("pn.import.ImportSection.waitingForWindowsHello") : tr("pn.vault.TotpControls.restorePreviousPassword")}
              </button>
            )}
          </span>
        )}
      </div>
      {mode === 'naming' && (
        <form className="ap-vault__totp-add" onSubmit={(e) => { e.preventDefault(); void saveNickname() }}>
          <label className="ap-field">
            <span>{tr("vaultui.nickname")}</span>
            <input type="text" autoComplete="off" spellCheck={false} maxLength={40} value={nick} placeholder={tr("pn.vault.TotpControls.workPersonalShared")} onChange={(e) => setNick(e.target.value)} />
          </label>
          <p className="ap-muted ap-vault__small">{NICKNAME_HELP}</p>
          <div className="ap-row">
            <button type="submit" className="ap-btn acira-button acira-button-primary ap-btn--primary ap-btn--sm" disabled={busy === 'nickname'}>
              {busy === 'nickname' ? tr("pn.import.ImportSection.waitingForWindowsHello") : tr("pn.vault.TotpControls.saveNickname")}
            </button>
            <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={() => setMode('idle')}>
              {tr("dialog.cancel")}
            </button>
          </div>
        </form>
      )}
      {mode === 'adding' && (
        <div className="ap-vault__totp-add">
          <label className="ap-field">
            <span>{tr("pn.vault.TotpControls.setupKeyOrOtpauthLink")}</span>
            <input type="password" autoComplete="off" spellCheck={false} value={text} placeholder={tr("pn.vault.TotpControls.jbswY3dpEhpk3pxp")} onChange={(e) => setText(e.target.value)} />
          </label>
          <p className="ap-muted ap-vault__small">{TOTP_PASTE_HELP}</p>
          <div className="ap-row">
            <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--primary ap-btn--sm" disabled={!text.trim() || busy === 'save'} onClick={() => void save({ input: text })}>
              {busy === 'save' ? tr("pn.import.ImportSection.waitingForWindowsHello") : tr("pn.vault.TotpControls.save2faKey")}
            </button>
            <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy === 'scan'} onClick={() => void scanQr('file')}>
              {tr("pn.vault.TotpControls.scanQrImage")}
            </button>
            <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy === 'scan'} onClick={() => void scanQr('clipboard')}>
              {tr("pn.vault.TotpControls.scanQrFromClipboard")}
            </button>
            <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={reset}>
              {tr("dialog.cancel")}
            </button>
          </div>
          {scan && (
            <div className="ap-vault__scan" role="status">
              <span>
                {trRich("pn.vault.TotpControls.foundA2faQrCode", { issuer: scan.issuer ? ` for ${scan.issuer}` : '', digits: scan.digits, period: scan.period })}</span>
              <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--primary ap-btn--sm" disabled={busy === 'save'} onClick={() => void save({ token: scan.token })}>
                {busy === 'save' ? tr("pn.import.ImportSection.waitingForWindowsHello") : tr("pn.vault.TotpControls.useThisQrCode")}
              </button>
            </div>
          )}
        </div>
      )}
      {status && <p className="ap-muted ap-vault__small" role="status">{status}</p>}
      {problem && <p className="ap-vault__problem" role="alert">{problem}</p>}
    </li>
  )
}

/** Per-login 2FA rows for one site. */
export function TotpList({ host, logins, onChanged }: { host: string; logins: VaultItemMeta[]; onChanged: (itemId: string, hasTotp: boolean) => void }) {
  return (
    <ul className="ap-vault__totp-list" aria-label={tr("pn.vault.TotpControls.2faKeysFor", { host: host })}>
      {logins.map((login) => (
        <TotpRow key={login.itemId} login={login} onChanged={onChanged} />
      ))}
    </ul>
  )
}

export function TotpDisclosure() {
  return <p className="ap-muted ap-vault__small" data-testid="vault-totp-disclosure">{TOTP_DISCLOSURE}</p>
}
