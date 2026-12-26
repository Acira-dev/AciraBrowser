// SPDX-License-Identifier: AGPL-3.0-only
// GUARD U8 (FIX17's mechanism, failed write only): the MCP SDK renews the connector's sign-in and hands the new pair to ConnectorOAuthProvider.saveTokens. A single-use refresh token is already spent by then, so a vault that
// refuses the write must not lose the pair: it stays in memory, is logged once without any token, and is written at the next use, never over a newer pair another writer stored. Fake vault, no network.
import { describe, expect, it } from 'vitest'
import { ConnectorOAuthProvider, type OAuthPersisted } from '../../src/mcp/oauth'

const pair = (n: number) => ({ access_token: `access-${n}-secret`, refresh_token: `refresh-${n}-secret`, token_type: 'Bearer', expires_in: 3600 })

function rig(start: OAuthPersisted = { tokens: pair(1) }) {
  let state: OAuthPersisted = start
  const v = { fail: false, writes: 0 }
  const vault = {
    read: () => state,
    write: (n: OAuthPersisted) => {
      if (v.fail) throw new Error('disk full while writing refresh-2-secret access-2-secret')
      v.writes++
      state = n
    },
  }
  const logs: string[] = []
  const provider = new ConnectorOAuthProvider({ vault, redirectUrl: 'http://127.0.0.1:1/oauth/callback', interactive: false, onWriteError: (m) => void logs.push(m) })
  return { provider, vault, v, logs, stored: () => state, setStored: (s: OAuthPersisted) => void (state = s) }
}

describe('a connector sign-in renewed by the SDK is never lost to a refused write', () => {
  it('1. a good write is stored, the in-flight sign-in values are dropped, and nothing is kept in memory', () => {
    const r = rig({ tokens: pair(1), verifier: 'v', state: 's', scope: 'read' })
    r.provider.saveTokens(pair(2))
    expect(r.stored().tokens).toEqual(pair(2))
    expect(r.stored().verifier).toBeUndefined()
    expect(r.stored().state).toBeUndefined()
    expect(r.stored().scope).toBe('read')
    expect(r.provider.tokens()).toEqual(pair(2))
    expect(r.v.writes).toBe(1)
    expect(r.logs).toEqual([])
    expect(r.provider.needsAuth).toBe(false)
  })

  it('2. a write the vault refuses does not throw, keeps the new pair in memory for the SDK, and logs once without a token', () => {
    const r = rig()
    r.v.fail = true
    expect(() => r.provider.saveTokens(pair(2))).not.toThrow()
    expect(r.stored().tokens).toEqual(pair(1)) // the vault still holds the spent pair
    expect(r.provider.tokens()).toEqual(pair(2)) // but the retry of the request gets the renewed one
    expect(r.provider.tokens()).toEqual(pair(2))
    expect(r.provider.needsAuth).toBe(false)
    expect(r.logs).toHaveLength(1)
    expect(r.logs[0]).not.toMatch(/secret|refresh-|access-/)
  })

  it('3. repeated refusals are logged once per streak; a later write that works clears the memory copy and the streak', () => {
    const r = rig()
    r.v.fail = true
    r.provider.saveTokens(pair(2))
    r.provider.saveTokens(pair(3))
    r.provider.tokens()
    expect(r.logs).toHaveLength(1)
    expect(r.provider.tokens()).toEqual(pair(3))
    r.v.fail = false
    expect(r.provider.tokens()).toEqual(pair(3)) // the retry at the next use wrote it
    expect(r.stored().tokens).toEqual(pair(3))
    expect(r.v.writes).toBe(1)
    r.provider.tokens()
    expect(r.v.writes).toBe(1) // not written twice
    r.v.fail = true
    r.provider.saveTokens(pair(4))
    expect(r.logs).toHaveLength(2) // a new streak is a new line
    expect(r.logs.join(' ')).not.toMatch(/secret|refresh-|access-/)
  })

  it('4. the retry never writes over a newer pair another writer stored meanwhile; theirs is used and ours dropped', () => {
    const r = rig()
    r.v.fail = true
    r.provider.saveTokens(pair(2))
    r.v.fail = false
    r.setStored({ tokens: pair(9), scope: 'read' }) // another process renewed and stored its own pair
    expect(r.provider.tokens()).toEqual(pair(9))
    expect(r.stored().tokens).toEqual(pair(9))
    expect(r.v.writes).toBe(0)
    expect(r.provider.tokens()).toEqual(pair(9)) // ours is gone for good, not resurrected later
  })

  it('5. disconnecting meanwhile wins: a signed-out vault is not refilled with the kept pair, and no token reaches any log', () => {
    const r = rig()
    r.v.fail = true
    r.provider.saveTokens(pair(2))
    r.v.fail = false
    r.setStored({}) // the person disconnected the connector
    expect(r.provider.tokens()).toBeUndefined()
    expect(r.stored().tokens).toBeUndefined()
    expect(r.v.writes).toBe(0)
    expect(JSON.stringify(r.logs)).not.toMatch(/secret|refresh-|access-/)
  })
})
