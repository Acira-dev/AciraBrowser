// SPDX-License-Identifier: AGPL-3.0-only
// Remote channels (Telegram, Slack, Discord): the shapes shared by the platform transports and the channel service.
// A TRANSPORT only moves bytes: it validates its token, delivers inbound messages / button presses, sends and edits messages. It decides nothing.
// EVERY decision (who may command, whether the window is open, what an approval press means, Stop) lives in the channel service (service.ts), once,
// so a new platform cannot get the security rules wrong.

export type ChannelPlatform = 'telegram' | 'slack' | 'discord'

export interface Inbound {
  /** The platform's id of the sender. Never a display name. */
  userId: string
  /** The conversation (Telegram chat id, Slack DM channel id, Discord DM channel id). */
  chatId: string
  /** A one-to-one conversation with the bot. Groups, channels and servers are never obeyed. */
  direct: boolean
  text: string
  /** When the platform says the message was sent (epoch ms). */
  at: number
  senderName?: string
}

export interface InboundAction {
  userId: string
  chatId: string
  direct: boolean
  /** What the button carried (our own short token; never anything a stranger can choose). */
  data: string
  at: number
  /** Platform-specific handle needed to acknowledge the press. */
  ack: string
  /** The message the button was on. */
  messageRef?: string
}

export interface OutButton {
  label: string
  data: string
  style?: 'primary' | 'danger'
}

export interface Outbound {
  text: string
  buttons?: OutButton[]
  image?: { bytes: Uint8Array; mime: string; name: string }
  /** A file (the evidence page of a shared report). Telegram and Discord send it; Slack does not (it needs a scope this app does not ask for). */
  document?: { bytes: Uint8Array; mime: string; name: string }
}

export interface Handlers {
  onMessage(m: Inbound): void
  onAction(a: InboundAction): void
  /** A problem the person should see ("token revoked"). Fixed codes only. */
  onProblem(code: 'auth_failed' | 'connection_lost' | 'rate_limited', detail?: string): void
}

export interface ChannelTransport {
  readonly platform: ChannelPlatform
  /** Checks the token(s) with the platform. Returns the bot's visible name. Throws IntegrationError('bad_token'). */
  identify(signal?: AbortSignal): Promise<{ botName: string; botId?: string }>
  /** Starts listening; resolves once connected (or throws). Messages sent while the transport was not running are NOT delivered. */
  start(h: Handlers): Promise<void>
  stop(): Promise<void>
  send(chatId: string, m: Outbound): Promise<{ ref?: string }>
  edit(chatId: string, ref: string, m: Outbound): Promise<void>
  /** Answers a button press (removes the spinner / shows a short note). Best effort. */
  ack(a: InboundAction, note?: string): Promise<void>
  readonly limits: { maxText: number; images: boolean; documents?: boolean }
}

export interface ChannelSecrets {
  /** Telegram bot token; Slack bot token (xoxb-); Discord bot token. */
  botToken: string
  /** Slack app-level token (xapp-) for Socket Mode. */
  appToken?: string
}

export type TransportFactory = (platform: ChannelPlatform, secrets: ChannelSecrets) => ChannelTransport
