// SPDX-License-Identifier: AGPL-3.0-only
// Beta 15 (security review R2-1): the account service's confirm guard empties every password in the write that first confirms an address (a stranger's could be on it). A password sign-up made here keeps its
// derived key in memory until the code is typed, then sets it again with the session the code gave; if that is refused the session ends, so no account is left signed in without its password.
import { describe, expect, it } from 'vitest'
import { createAuthClient, type AuthClient } from '../../src/cloud/auth'
import { createSessionManager, memorySessionStore } from '../../src/cloud/session'
import { createSignIn } from '../../src/cloud/signin'
import { CONFIG, session } from './helpers'

function harness(over: Partial<AuthClient> = {}) {
  const calls: string[] = []
  const real = createAuthClient({ config: CONFIG, fetch: (async () => new Response('{}')) as typeof fetch })
  const auth = {
    authorizeUrl: real.authorizeUrl, passwordSignIn: real.passwordSignIn, recover: real.recover, hasSecondStep: async () => false, hasKeyRows: async () => false,
    signUp: async ({ email }: { email: string }) => { calls.push(`signup ${email}`) },
    resend: async () => { calls.push('resend') },
    sendMagicLink: async () => { calls.push('magic') },
    verifyEmailCode: async () => session(0, { accessToken: 'from-code' }),
    exchangeCode: async () => session(0),
    refresh: async () => session(0),
    updatePassword: async (token: string, key: string) => { calls.push(`password ${token} ${key.length}`) },
    signOut: async (token: string) => { calls.push(`signout ${token}`) },
    ...over,
  } as unknown as AuthClient
  const mgr = createSessionManager({ store: memorySessionStore(), auth })
  const ctl = createSignIn({ auth, session: mgr, openExternal: () => undefined })
  return { ctl, mgr, calls }
}
const KEY = 'k'.repeat(43)

describe('a password sign-up through the open sign-up (Beta 15, red team R2-1)', () => {
  it('sets the derived key again with the session the code gave, then keeps the session', async () => {
    const h = harness()
    await h.ctl.begin({ kind: 'create', email: 'jordan@example.com', authKey: KEY } as never)
    await h.ctl.verifyCode('jordan@example.com', '123456')
    expect(h.calls).toContain('password from-code 43')
    expect((await h.mgr.current())?.accessToken).toBe('from-code')
  })
  it('a refused password ends the session: nothing is left signed in without its password', async () => {
    const h = harness({ updatePassword: async () => { throw new Error('refused') } })
    await h.ctl.begin({ kind: 'create', email: 'jordan@example.com', authKey: KEY } as never)
    await expect(h.ctl.verifyCode('jordan@example.com', '123456')).rejects.toThrow()
    expect(h.calls).toContain('signout from-code')
    expect(await h.mgr.current()).toBeNull()
  })
  it('a new code for the same sign-up keeps the key; another address does not get it', async () => {
    const h = harness()
    await h.ctl.begin({ kind: 'create', email: 'jordan@example.com', authKey: KEY } as never)
    await h.ctl.begin({ kind: 'resend', email: 'jordan@example.com' } as never)
    await h.ctl.verifyCode('jordan@example.com', '123456')
    expect(h.calls).toContain('password from-code 43')
    const other = harness()
    await other.ctl.begin({ kind: 'create', email: 'jordan@example.com', authKey: KEY } as never)
    await other.ctl.verifyCode('sam@example.com', '123456', { type: 'signup' })
    expect(other.calls.some((c) => c.startsWith('password'))).toBe(false)
  })
  it('R3-1: a password sign-in to an account that still waits for its code keeps the key and sets it after the code', async () => {
    const { CloudError } = await import('../../src/cloud/errors')
    const h = harness({ passwordSignIn: async () => { throw new CloudError('unconfirmed') } } as never)
    await expect(h.ctl.begin({ kind: 'password', email: 'jordan@example.com', authKey: KEY } as never)).rejects.toThrow()
    await h.ctl.verifyCode('jordan@example.com', '123456')
    expect(h.calls).toContain('password from-code 43')
  })
  it('the password change is tried once more when the line drops, before the session is given up', async () => {
    let tries = 0
    const h = harness({ updatePassword: async () => { tries += 1; if (tries === 1) throw new Error('offline') } } as never)
    await h.ctl.begin({ kind: 'create', email: 'jordan@example.com', authKey: KEY } as never)
    await h.ctl.verifyCode('jordan@example.com', '123456')
    expect(tries).toBe(2)
    expect((await h.mgr.current())?.accessToken).toBe('from-code')
  })
})
