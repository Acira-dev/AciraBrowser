import { tr } from '../../ui/tr'
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Phone (F29): what main reports for the LAN listener (`phone.status`). The pairing URL carries a one-time secret in its
// fragment: it is drawn as a QR code and never shown as text, logged or stored by the panel.

export interface PhoneDevice {
  deviceId: string
  name: string
  pairedAt: number | null
  lastSeenAt: number | null
  /** R101 SEC-L2b: a phone paired over plain Wi-Fi can only Stop and answer low-risk questions; one paired through the encrypted relay can approve everything. */
  pairedVia?: 'lan' | 'relay'
}

export interface PhoneCandidate {
  ip: string
  name: string
}

export interface PhonePairing {
  deviceId: string
  expiresAt: number
  url: string
}

export interface PhoneRelay {
  /** Acira Cloud is configured and this build can open the connection. */
  available: boolean
  /** Why not: not_configured | not_allowed | bad_url | no_websocket. */
  reason: string | null
  enabled: boolean
  state: 'off' | 'connecting' | 'connected' | 'error'
  connected: boolean
  /** Address of the cloud-hosted phone page (the QR code points there when the PC is not on the LAN). */
  pageUrl: string | null
}

export interface PhoneStatus {
  enabled: boolean
  ip: string | null
  port: number
  candidates: PhoneCandidate[]
  devices: PhoneDevice[]
  pairing: PhonePairing | null
  relay: PhoneRelay
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

export function normalizeStatus(raw: unknown): PhoneStatus {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const candidates = Array.isArray(r.candidates)
    ? (r.candidates as unknown[]).filter((c): c is PhoneCandidate => !!c && typeof (c as PhoneCandidate).ip === 'string').map((c) => ({ ip: c.ip, name: typeof c.name === 'string' ? c.name : '' }))
    : []
  const devices = Array.isArray(r.devices)
    ? (r.devices as unknown[])
        .filter((d): d is Record<string, unknown> => !!d && typeof (d as { deviceId?: unknown }).deviceId === 'string')
        .map((d) => ({ deviceId: String(d.deviceId), name: typeof d.name === 'string' && d.name ? d.name : 'Phone', pairedAt: num(d.pairedAt), lastSeenAt: num(d.lastSeenAt), pairedVia: d.pairedVia === 'relay' ? ('relay' as const) : ('lan' as const) }))
    : []
  const p = r.pairing && typeof r.pairing === 'object' ? (r.pairing as Record<string, unknown>) : null
  // The QR code is a LAN address of this computer (http://<private ip>:port/p/#...) or the cloud-hosted phone page main reported (relay.pageUrl);
  // anything else is not drawn.
  const relay = normalizeRelay(r.relay)
  const hosted = relay.pageUrl ? `${relay.pageUrl}#k=` : null
  const pairing =
    p && typeof p.url === 'string' && typeof p.deviceId === 'string' && num(p.expiresAt) !== null && (/^http:\/\/[0-9.]+:\d+\/p\/#k=/.test(p.url) || (hosted !== null && p.url.startsWith(hosted)))
      ? { deviceId: p.deviceId, expiresAt: p.expiresAt as number, url: p.url }
      : null
  return { enabled: r.enabled === true, ip: typeof r.ip === 'string' ? r.ip : null, port: num(r.port) ?? 47822, candidates, devices, pairing, relay }
}

export function normalizeRelay(raw: unknown): PhoneRelay {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const state = r.state === 'connecting' || r.state === 'connected' || r.state === 'error' ? r.state : 'off'
  const page = typeof r.pageUrl === 'string' && /^https?:\/\//.test(r.pageUrl) ? r.pageUrl : null
  return { available: r.available === true, reason: typeof r.reason === 'string' ? r.reason : r.available === true ? null : 'not_configured', enabled: r.enabled === true, state, connected: r.connected === true, pageUrl: page }
}

const RELAY_REASONS: Record<string, string> = {
  not_configured: tr("pn.phone.model.aciraCloudIsNotAvailable"),
  not_allowed: tr("pn.phone.model.thisCloudAddressCannotBe"),
  bad_url: tr("pn.phone.model.theAciraCloudAddressIs"),
  no_websocket: tr("pn.phone.model.thisBuildCannotOpenA"),
}
export const relayReasonText = (reason: string | null): string => RELAY_REASONS[reason ?? 'not_configured'] ?? RELAY_REASONS.not_configured!

export function relayStateText(relay: PhoneRelay): string {
  if (!relay.enabled) return ''
  if (relay.connected) return tr("pn.phone.model.connectedToAciraCloud")
  return relay.state === 'error' ? tr("pn.phone.model.cannotReachAciraCloudRight") : tr("pn.phone.model.connectingToAciraCloud")
}

/** "4:12" style countdown, or null once the QR code has expired. */
export function countdown(expiresAt: number, now: number): string | null {
  const left = Math.ceil((expiresAt - now) / 1000)
  if (left <= 0) return null
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
}

export function seenText(device: PhoneDevice, now: number): string {
  const at = device.lastSeenAt ?? device.pairedAt
  if (at === null) return tr("pn.phone.model.paired")
  const minutes = Math.max(0, Math.floor((now - at) / 60000))
  if (minutes < 1) return tr("pn.phone.model.seenJustNow")
  if (minutes < 60) return tr("pn.phone.model.seenMinAgo", { minutes: minutes })
  const hours = Math.round(minutes / 60)
  return hours < 48 ? tr("pn.phone.model.seenHoursAgo", { count: hours }) : tr("pn.phone.model.seenDaysAgo", { count: Math.round(hours / 24) })
}

export const FIREWALL_NOTE = tr("pn.phone.model.theFirstTimeWindowsAsks")
export const CLEARTEXT_NOTE = tr("pn.phone.model.onYourHomeNetworkThe")
export const RELAY_NOTE = tr("pn.phone.model.aciraCloudCarriesOnlyScrambled")
export const RELAY_NO_PAGE_NOTE = tr("pn.phone.model.phonesPairedOnYourWi")
export const LIMITS_NOTE = tr("pn.phone.model.aPhoneCanAllowOnce")
