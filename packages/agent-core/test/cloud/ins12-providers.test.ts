// SPDX-License-Identifier: AGPL-3.0-only
// INS12: the product says `microsoft`; the sign-in service says `azure`. The mapping sits at the wire boundary (authorizeUrl), an unknown id is refused, and `microsoft` never appears on the wire.
import { describe, expect, it } from 'vitest'
import { createAuthClient, productProviderOf } from '../../src/cloud/auth'
import { createSignIn } from '../../src/cloud/signin'
import { createSessionManager, memorySessionStore } from '../../src/cloud/session'
import { CONFIG } from './helpers'
import { fakeAuthorize } from './fake-gotrue'

const auth = createAuthClient({ config: CONFIG, fetch: (async () => new Response('{}')) as typeof fetch })
const url = (provider: string) => auth.authorizeUrl({ provider, redirectTo: 'http://127.0.0.1:5555/acira-auth/callback', challenge: 'CHAL' })

describe('INS12: provider ids at the wire boundary', () => {
  it.each([['google', 'google', null], ['github', 'github', null], ['microsoft', 'azure', 'email']] as const)('%s is sent as %s (scopes %s) and the real service accepts it', (product, wire, scopes) => {
    const u = new URL(url(product))
    expect(u.searchParams.get('provider')).toBe(wire)
    expect(u.searchParams.get('scopes')).toBe(scopes)
    expect(fakeAuthorize(u.toString()).status).toBe(302)
  })
  it('the fake of the service refuses microsoft exactly like the real one (the class of bug this guards)', () => {
    const r = fakeAuthorize('http://x/auth/v1/authorize?provider=microsoft')
    expect(r).toMatchObject({ status: 400, body: { error_code: 'validation_failed', msg: 'Unsupported provider' } })
  })
  it('an id the table does not know is refused, never passed through (not even the service\'s own name azure, or a look-alike)', () => {
    for (const bad of ['azure', 'Microsoft', 'apple', '', 'constructor', '__proto__', 'google&provider=azure']) expect(() => url(bad), bad).toThrow()
  })
  it('the way back: the service\'s id maps to the product id (a session saying azure is shown as Microsoft); an unknown one is undefined', () => {
    expect(productProviderOf('azure')).toBe('microsoft')
    expect(productProviderOf('google')).toBe('google')
    expect(productProviderOf('github')).toBe('github')
    expect(productProviderOf('microsoft')).toBeUndefined()
    expect(productProviderOf('apple')).toBeUndefined()
  })
  it('a whole sign-in with the Microsoft button opens an address with provider=azure and the string "microsoft" nowhere in it', async () => {
    const opened: string[] = []
    const ctl = createSignIn({ auth, session: createSessionManager({ store: memorySessionStore(null), auth }), openExternal: u => { opened.push(u) } })
    const { completion } = await ctl.begin({ kind: 'oauth', provider: 'microsoft' })
    completion.catch(() => undefined)
    expect(opened).toHaveLength(1)
    expect(new URL(opened[0]!).searchParams.get('provider')).toBe('azure')
    expect(opened[0]!.toLowerCase()).not.toContain('microsoft')
    expect(fakeAuthorize(opened[0]!).status).toBe(302)
    ctl.cancel()
  })
  it('(c) the service refuses to link an identity (e-mail already used by another sign-in method): the person gets the plain "did not work" sentence, nothing about accounts being made', async () => {
    const ctl = createSignIn({ auth, session: createSessionManager({ store: memorySessionStore(null), auth }), openExternal: () => undefined, redirect: 'deeplink' })
    const { completion } = await ctl.begin({ kind: 'oauth', provider: 'microsoft' })
    expect(ctl.handleDeepLink('acira://auth/callback?error=server_error&error_code=identity_already_exists&error_description=Identity+already+linked')).toBe(true)
    await expect(completion).rejects.toMatchObject({ code: 'auth_failed', message: 'Sign-in did not work. Try again.' })
  })
})
