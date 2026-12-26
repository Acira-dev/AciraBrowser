// SPDX-License-Identifier: AGPL-3.0-only
// Q-SEC2 (board security #1, 17 Nov): a quarantine trial holds every HTTP(S) request and every NEW socket handshake, but it cannot hold or read the frames
// of a WebSocket / WebTransport / RTC data channel the page opened BEFORE the click. Apps such as WhatsApp Web or Telegram Web send a change ("Block",
// "Archive chat", "Mute") over such a socket, so their trial shows "nothing held" while the change has already reached the server. For the delegated-profile
// trial (another person's account, a change-labelled click) "nothing held" is then no evidence at all: such a click keeps the pre-click question.
// Pages whose writes go over HTTP (Gmail, most sites) keep the trial. EventSource and long-polling are not counted: they have no client-to-server path,
// so a write there is a new HTTP request, which the trial holds.

import type { TrialHost } from '../contracts'

/**
 * Sites known to send user actions over a persistent socket (registrable domain or an exact host and its subdomains). Belt and braces for the census:
 * a socket such a page opens lazily is a new handshake (held), and an already-open one is in the census; the list covers a census that misses one.
 */
export const SOCKET_WRITE_SITES: readonly string[] = [
  'whatsapp.com', 'telegram.org', 'discord.com', 'slack.com', 'messenger.com', 'figma.com', 'linear.app', 'teams.microsoft.com', 'teams.live.com', 'web.skype.com',
]

function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    return new URL(url).hostname.toLowerCase().replace(/\.+$/, '') || undefined
  } catch {
    return undefined
  }
}

export function isSocketWriteSite(url: string | undefined): boolean {
  const host = hostOf(url)
  return !!host && SOCKET_WRITE_SITES.some((s) => host === s || host.endsWith(`.${s}`))
}

/**
 * Why a delegated trial on this tab could not observe the click's effect (the trial is then skipped and the delegated Ask stays a pre-click question),
 * or undefined when the page's writes can only leave through requests the trial holds. Fails closed: no census API, an unwatched tab, an unresolved
 * census or a throwing host all count as "cannot tell".
 */
export function delegatedChannelGap(trial: Pick<TrialHost, 'channels'>, tabId: string, url: string | undefined): string | undefined {
  if (isSocketWriteSite(url)) return 'socket_site'
  if (typeof trial.channels !== 'function') return 'channels_unknown'
  let summary: string | undefined
  try {
    summary = trial.channels(tabId as never)?.summary
  } catch {
    return 'channels_unknown'
  }
  if (summary === 'none') return undefined
  if (summary === 'same_site' || summary === 'cross_site') return `open_channel_${summary}`
  return 'channels_unknown'
}
