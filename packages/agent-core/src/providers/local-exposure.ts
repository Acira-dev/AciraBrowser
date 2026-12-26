// SPDX-License-Identifier: AGPL-3.0-only
// R101 SEC-L2b (S2 item 6, K6): a local model server that other computers can reach (the person's Ollama listening on every network address, or an address on the network instead of this
// computer) answers anyone on that network, without a sign-in, and sees every page text and question sent to it. Said plainly, once, when the person adds it. Pure: nothing is probed.

import { say, type Say } from '../say'
import { isLocalOrPrivateHost } from './base-url'

const bare = (host: string): string => host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
const isLoopback = (host: string): boolean => /^(localhost|127(?:\.\d{1,3}){3}|::1)$/.test(bare(host))
const hostOf = (raw: string): string | undefined => {
  try { return new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`).hostname } catch { return undefined }
}

/** Does OLLAMA_HOST ("0.0.0.0:11434", ":11434", "http://192.168.1.5") bind the server beyond this computer? An empty value is Ollama's default: this computer only. */
export function ollamaListensBeyondThisComputer(env: NodeJS.ProcessEnv): boolean {
  const raw = (env.OLLAMA_HOST ?? '').trim()
  if (!raw) return false
  const host = hostOf(raw.startsWith(':') ? `127.0.0.1${raw}` : raw)
  return !!host && !isLoopback(host)
}

/**
 * The sentence to show when a model server is added at `baseUrl`, or undefined. An address that is not this computer (a LAN address or name) is a server on someone's computer on that network;
 * a loopback address with Ollama bound to every address is this computer's server opened to the network.
 */
export function localServerExposure(baseUrl: string | undefined, env: NodeJS.ProcessEnv): Say | undefined {
  const host = baseUrl ? hostOf(baseUrl) : undefined
  if (host && !isLoopback(host) && isLocalOrPrivateHost(host)) return say('say.provider.on_network')
  if (host && isLoopback(host) && ollamaListensBeyondThisComputer(env)) return say('say.provider.listens_everywhere')
  return undefined
}
