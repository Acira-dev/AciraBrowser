// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/cdp-protocol/src/generated/create-api.ts
// and packages/browser-core/src/core/connection.ts, AGPL-3.0-or-later; modified for Acira.
//
// BrowserOS generates a fully typed ProtocolApi for the whole CDP surface. Acira only uses a few dozen
// methods, so the typed surface is replaced by a loosely typed Proxy over contracts.CdpTransport:
//   api.Runtime.evaluate({...})        -> transport.send('Runtime.evaluate', {...}, sessionId)
//   api.Target.on('attachedToTarget')  -> transport.on('Target.attachedToTarget', ...) filtered by sessionId
// The shape of every call site in the ported observer/input code is therefore unchanged.

import type { CdpTransport } from '../contracts'

export type SessionId = string
export type FrameId = string

/** A CDP domain proxy. Every property is an async method; `on` subscribes to a domain event. */
export type DomainApi = Record<string, any>

/** Loosely typed CDP surface bound to one session (root page session when sessionId is undefined). */
export type ProtocolApi = Record<string, DomainApi>

function createDomainProxy(
  domain: string,
  transport: CdpTransport,
  sessionId: SessionId | undefined,
): DomainApi {
  return new Proxy(Object.create(null), {
    get(_, method: string | symbol) {
      if (typeof method !== 'string') return undefined
      if (method === 'on') {
        return (event: string, handler: (params: any) => void) =>
          transport.on(`${domain}.${event}`, (params, eventSessionId) => {
            // Root-session subscribers only see root events; child sessions only their own.
            if ((eventSessionId || '') !== (sessionId || '')) return
            handler(params)
          })
      }
      return (params?: Record<string, unknown>) =>
        transport.send(`${domain}.${method}`, params ?? {}, sessionId || undefined)
    },
  })
}

/**
 * Builds a ProtocolApi bound to `sessionId` (omit for the page's own root session). Domains are
 * created lazily on first access so any CDP domain name works without a registry.
 */
export function createProtocolApi(
  transport: CdpTransport,
  sessionId?: SessionId,
): ProtocolApi {
  const domains = new Map<string, DomainApi>()
  return new Proxy(Object.create(null), {
    get(_, domain: string | symbol) {
      if (typeof domain !== 'string') return undefined
      let api = domains.get(domain)
      if (!api) {
        api = createDomainProxy(domain, transport, sessionId)
        domains.set(domain, api)
      }
      return api
    },
  }) as ProtocolApi
}

/** What the ported code needs from a page-scoped CDP connection. */
export interface CdpConnection extends ProtocolApi {}

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))
export { delay }
