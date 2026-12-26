// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Phone (F29): opt-in toggle, the private network address to listen on, the firewall note, a QR code that expires after
// five minutes and pairs one phone, the paired phones with Revoke. The phone can only Allow once, Deny or Stop.
import { HowItWorks } from '../../settings/HowItWorks'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ipc } from '../../ipc/client'
import { tr, trRich, useTr } from '../../ui/tr'
import './phone.css'
/** The firewall question is Windows's: on a Mac or Linux the note about it would be a sentence about another computer. */
const firewallAsks = (): boolean => !/mac|linux|iphone|ipad/i.test(typeof navigator === 'undefined' ? '' : navigator.platform || '')
import { QrCode } from './QrCode'
import { CLEARTEXT_NOTE, countdown, FIREWALL_NOTE, LIMITS_NOTE, normalizeStatus, RELAY_NO_PAGE_NOTE, RELAY_NOTE, relayReasonText, relayStateText, seenText, type PhoneStatus } from './model'

const POLL_MS = 3000
/** While a pairing code is on screen the person is holding a phone up to it: a newly paired phone should appear within a second, not after the slow poll. */
const PAIRING_POLL_MS = 1000

const errorText = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback)

/** Adapters a phone can never reach (99 SETP-10): the first choice is never one of these. */
const VIRTUAL_ADAPTER = /vethernet|wsl|hyper-v|virtualbox|vmware|docker|loopback|vpn|tap-|tailscale|zerotier/i
/** Addresses the common virtual networks use (VirtualBox host-only 192.168.56.x, docker-machine 192.168.99.x, link-local 169.254.x, a .1 gateway of a 172.16-31 virtual switch): a phone cannot reach them (UX pass FC, U3-45). */
const VIRTUAL_ADDRESS = /^(192\.168\.(56|99)\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.\d+\.1$)/
const WIFI_NAME = /wi-?fi|wlan|wireless/i
const rank = (c: { ip: string; name?: string }): number => (VIRTUAL_ADAPTER.test(c.name ?? '') || VIRTUAL_ADDRESS.test(c.ip) ? 2 : WIFI_NAME.test(c.name ?? '') ? 0 : 1)
const best = (cs: ReadonlyArray<{ ip: string; name?: string }>) => [...cs].sort((a, b) => rank(a) - rank(b))[0]

export function PhoneSection() {
  const t = useTr()
  const [status, setStatus] = useState<PhoneStatus | undefined>()
  const [ip, setIp] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const [now, setNow] = useState(() => Date.now())
  const mounted = useRef(true)

  const apply = useCallback((raw: unknown) => {
    const next = normalizeStatus(raw)
    if (!mounted.current) return next
    setStatus(next)
    setIp((current) => current || next.ip || best(next.candidates)?.ip || '') // the home Wi-Fi / Ethernet address, not a virtual adapter (WSL, Hyper-V, VPN ...)
    return next
  }, [])

  const refresh = useCallback(async () => {
    try {
      apply(await ipc().invoke('phone.status'))
    } catch {
      /* keep what is shown */
    }
  }, [apply])

  const pairingOpen = Boolean(status?.pairing)
  useEffect(() => {
    mounted.current = true
    void refresh()
    const poll = setInterval(() => {
      setNow(Date.now())
      void refresh()
    }, pairingOpen ? PAIRING_POLL_MS : POLL_MS)
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => {
      mounted.current = false
      clearInterval(poll)
      clearInterval(tick)
    }
  }, [refresh, pairingOpen])

  const call = async (name: 'phone.pair' | 'phone.revoke', payload: unknown, fallback: string) => {
    setBusy(true)
    setProblem(undefined)
    try {
      const out = await ipc().invoke<Record<string, unknown>>(name, payload)
      apply(name === 'phone.revoke' ? out?.status : out)
    } catch (error) {
      setProblem(errorText(error, fallback))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const toggleRelay = (on: boolean) => call('phone.pair', { action: on ? 'relay_enable' : 'relay_disable' }, on ? tr("pn.phone.PhoneSection.phoneApprovalsFromAnywhereCould2") : tr("pn.phone.PhoneSection.phoneApprovalsFromAnywhereCould"))
  const toggle = (on: boolean) => (on ? call('phone.pair', { action: 'enable', ip }, tr("pn.phone.PhoneSection.phoneApprovalsCouldNotBe2")) : call('phone.pair', { action: 'disable' }, tr("pn.phone.PhoneSection.phoneApprovalsCouldNotBe")))
  const showCode = () => call('phone.pair', { action: 'qr' }, tr("pn.phone.PhoneSection.aNewCodeCouldNot"))
  const revoke = (deviceId: string) => call('phone.revoke', { deviceId }, tr("pn.phone.PhoneSection.thatPhoneCouldNotBe"))

  if (!status) return <p className="ap-muted">{tr("pn.phone.PhoneSection.checkingPhoneApprovals")}</p>
  const left = status.pairing ? countdown(status.pairing.expiresAt, now) : null

  return (
    <div className="ap-phone">
      <HowItWorks>
      <p className="ap-phone__lead">{tr("pn.phone.PhoneSection.answerAciraFromYourPhone")}</p>
      </HowItWorks>

      <label className="ap-check ap-check--block">
        <input type="checkbox" checked={status.enabled} disabled={busy || (!status.enabled && !ip)} onChange={(e) => void toggle(e.target.checked)} />
        <span>{tr("pn.phone.PhoneSection.letAPairedPhoneAnswer")}</span>
      </label>

      {!status.enabled && (
        <>
          {status.candidates.length === 0 ? (
            <p className="ap-muted ap-phone__small">{tr("pn.phone.PhoneSection.noPrivateNetworkWasFound")}</p>
          ) : (
            <details className="ap-phone__adv" data-testid="phone-address">
              <summary>{trRich("pn.phone.PhoneSection.thisComputerSAddressOn", { ip: ip })}</summary>
              <label className="ap-field ap-phone__ip">
                <span>{tr("pn.phone.PhoneSection.addressYourPhoneShouldUse")}</span>
                <select value={ip} onChange={(e) => setIp(e.target.value)} disabled={busy}>
                  {status.candidates.map((c) => (
                    <option key={c.ip} value={c.ip}>
                      {c.ip}
                      {c.name ? ` (${c.name})` : ''}
                    </option>
                  ))}
                </select>
              </label>
            </details>
          )}
          {firewallAsks() && <p className="ap-muted ap-phone__small">{FIREWALL_NOTE}</p>}
        </>
      )}

      <div className="ap-phone__relay" data-testid="phone-relay">
        <label className="ap-check ap-check--block">
          <input type="checkbox" checked={status.relay.enabled} disabled={busy || !status.relay.available} onChange={(e) => void toggleRelay(e.target.checked)} />
          <span>{tr("pn.phone.PhoneSection.alsoLetAPairedPhone")}</span>
        </label>
        {!status.relay.available && <p className="ap-muted ap-phone__small">{trRich("pn.phone.PhoneSection.sameWiFiApprovalsStill", { reason: relayReasonText(status.relay.reason) })}</p>}
        {status.relay.available && !status.relay.enabled && <p className="ap-muted ap-phone__small">{RELAY_NOTE}</p>}
        {status.relay.enabled && (
          <>
            <p className="ap-muted ap-phone__small" role="status">
              {relayStateText(status.relay)}
            </p>
            <p className="ap-muted ap-phone__small">{RELAY_NOTE}</p>
            {!status.relay.pageUrl && !status.enabled && <p className="ap-muted ap-phone__small">{RELAY_NO_PAGE_NOTE}</p>}
          </>
        )}
      </div>

      {(status.enabled || (status.relay.enabled && status.relay.pageUrl)) && (
        <>
          {status.enabled && (
            <p className="ap-muted ap-phone__small">
              {trRich("pn.phone.PhoneSection.listeningOnForPhonesOn", { ip: status.ip, port: String(status.port) })}</p>
          )}
          <div className="ap-card ap-phone__pair">
            {status.pairing && left ? (
              <>
                <QrCode text={status.pairing.url} label={tr("pn.phone.PhoneSection.qrCodeToPairA")} />
                <div className="ap-phone__pairtext">
                  <strong>{tr("pn.phone.PhoneSection.scanWithYourPhoneS")}</strong>
                  <span className="ap-muted ap-phone__small">{trRich("pn.phone.PhoneSection.theCodeWorksOnceAnd", { left: left })}</span>
                  <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" disabled={busy} onClick={() => void showCode()}>
                    {tr("pn.phone.PhoneSection.newCode")}
                  </button>
                </div>
              </>
            ) : (
              <div className="ap-phone__pairtext">
                <strong>{tr("pn.phone.PhoneSection.pairAPhone")}</strong>
                <span className="ap-muted ap-phone__small">{status.pairing ? tr("pn.phone.PhoneSection.theLastCodeExpired") : tr("pn.phone.PhoneSection.showACodeAndScan")}</span>
                <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--primary" disabled={busy} onClick={() => void showCode()}>
                  {tr("pn.phone.PhoneSection.showQrCode")}
                </button>
              </div>
            )}
          </div>
        </>
      )}

      <h3 className="ap-phone__h">{tr("pn.phone.PhoneSection.pairedPhones")}</h3>
      {status.devices.length === 0 ? (
        <p className="ap-muted ap-phone__small">{tr("pn.phone.PhoneSection.noPhoneIsPaired")}</p>
      ) : (
        <ul className="ap-phone__devices" aria-label={tr("pn.phone.PhoneSection.pairedPhones")}>
          {status.devices.map((device) => (
            <li key={device.deviceId} className="ap-phone__device">
              <div className="ap-phone__who">
                <strong>{device.name}</strong>
                <span className="ap-muted ap-phone__small">{seenText(device, now)}</span>
                {device.pairedVia !== 'relay' && <span className="ap-muted ap-phone__small" data-testid="phone-repair">{t('phone.repair')}</span>}
              </div>
              <button type="button" className="ap-btn acira-button acira-button-quiet acira-button-danger ap-btn--sm ap-btn--stop" disabled={busy} onClick={() => void revoke(device.deviceId)} aria-label={tr("se.removeAria", { name: device.name })}>
                {tr("acirasidebar.remove")}
              </button>
            </li>
          ))}
        </ul>
      )}

      {problem && (
        <p className="ap-phone__problem" role="alert">
          {problem}
        </p>
      )}
      <p className="ap-muted ap-phone__small">{LIMITS_NOTE}</p>
      <p className="ap-muted ap-phone__small">{CLEARTEXT_NOTE}</p>
    </div>
  )
}
