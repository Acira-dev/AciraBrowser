// SPDX-License-Identifier: AGPL-3.0-only
// R101 receipt (decision 6): "before sending your saved login to <site>" only when Acira's own vault filled that login into THIS page in this run.
import { describe, expect, it } from 'vitest'
import { loginFillOf, savedLoginTo } from '../../src/runtime/saved-login'

const at = (url: string, over: Record<string, unknown> = {}): never => ({ url, origin: new URL(url).origin, target: { documentId: 'D1', ...over } }) as never

describe('savedLoginTo', () => {
  const fill = loginFillOf(at('https://portal.example/login'))
  it('is the page\'s site after the vault filled the login into this page', () => {
    expect(savedLoginTo(fill, at('https://portal.example/login'))).toBe('portal.example')
  })
  it('names the form\'s own site when its action goes to another site, plainly', () => {
    expect(savedLoginTo(fill, at('https://portal.example/login', { formAction: 'https://login.evil.test/collect' }))).toBe('evil.test')
    expect(savedLoginTo(fill, at('https://portal.example/login', { formAction: 'https://portal.example/session' }))).toBe('portal.example')
  })
  it('is nothing when the vault did not fill, or the tab went to another site, another document or another address since', () => {
    expect(savedLoginTo(undefined, at('https://portal.example/login'))).toBeUndefined()
    expect(savedLoginTo(fill, at('https://other.example/login'))).toBeUndefined()
    expect(savedLoginTo(fill, at('https://portal.example/login', { documentId: 'D2' }))).toBeUndefined()
    const noDoc = loginFillOf({ url: 'https://portal.example/login', origin: 'https://portal.example' } as never)
    expect(savedLoginTo(noDoc, { url: 'https://portal.example/login', origin: 'https://portal.example' } as never)).toBe('portal.example')
    expect(savedLoginTo(noDoc, { url: 'https://portal.example/home', origin: 'https://portal.example' } as never)).toBeUndefined()
  })
  it('a look-alike host is another site', () => {
    expect(savedLoginTo(fill, at('https://portal.example.evil.test/login'))).toBeUndefined()
  })
})

describe('loginFillOf', () => {
  it('keeps only the node ids of the fields the vault typed into (never a value)', () => {
    const f = loginFillOf({ url: 'https://portal.example/login', origin: 'https://portal.example', fields: [{ target: { backendNodeId: 7, frameId: 'F', role: 'textbox' }, text: 'secret' }, { target: { backendNodeId: 9, role: 'textbox' }, text: '' }] } as never)
    expect(f?.fields).toEqual([{ backendNodeId: 7, frameId: 'F' }, { backendNodeId: 9 }])
    expect(JSON.stringify(f)).not.toContain('secret')
  })
})
