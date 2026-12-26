// SPDX-License-Identifier: AGPL-3.0-only
// PERF1: the core's copy of the HOST's unseen-site rule (runtime/trial-shell.ts hostUnseenRule, used when a cut build's server-judged chain has no opinion, exactly where the uncut build hands the
// request back to the host) must read like the host's own rule (desktop/agent/quarantine-trial.cjs). A change on either side fails here.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { HOST_PASSIVE_TYPES, hostUnseenRule } from '../../src/runtime/trial-shell'

const hostSrc = readFileSync(path.resolve(__dirname, '../../../../desktop/agent/quarantine-trial.cjs'), 'latin1')

describe('PERF1: the host\'s unseen-site rule, as the core reads it', () => {
  it('the passive types are the host\'s PASSIVE_TYPES, and the host\'s branch still reads as the core copies it', () => {
    const m = /const PASSIVE_TYPES = new Set\(\[([^\]]*)\]\)/.exec(hostSrc)
    expect(m, 'the host still has PASSIVE_TYPES').not.toBeNull()
    const host = [...m![1]!.matchAll(/'([^']+)'/g)].map((x) => x[1]).sort()
    expect([...HOST_PASSIVE_TYPES].sort()).toEqual(host)
    expect(hostSrc).toContain("const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])")
    expect(hostSrc).toContain("const ws = type === 'webSocket' || /^wss?:/i.test(url)")
    expect(hostSrc).toContain('const unsafe = !SAFE_METHODS.has(method) || hasBody || ws')
    expect(hostSrc).toContain("if (!unsafe && PASSIVE_TYPES.has(type) && details.url.length < 512) { void loading; rememberLoaded(watch, site, url); return undefined; }")
    expect(hostSrc).toContain("reason = unsafe ? 'unseen_cross_site_unsafe' : 'unseen_cross_site'")
  })

  it('reads every case of the branch', () => {
    expect(hostUnseenRule({ url: 'https://cdn.other.example/a.js', method: 'GET', resourceType: 'script' })).toBe('pass')
    expect(hostUnseenRule({ url: 'https://cdn.other.example/a.json', method: 'GET', resourceType: 'xhr' })).toBe('pass')
    expect(hostUnseenRule({ url: 'https://cdn.other.example/a.json', method: 'GET', resourceType: 'fetch' })).toBe('unseen_cross_site')
    expect(hostUnseenRule({ url: `https://cdn.other.example/${'a'.repeat(520)}`, method: 'GET', resourceType: 'image' })).toBe('unseen_cross_site')
    expect(hostUnseenRule({ url: 'https://api.other.example/c', method: 'POST', resourceType: 'xhr' })).toBe('unseen_cross_site_unsafe')
    expect(hostUnseenRule({ url: 'https://api.other.example/c', method: 'GET', resourceType: 'image', upload: { present: true, bytes: 3 } })).toBe('unseen_cross_site_unsafe')
    expect(hostUnseenRule({ url: 'wss://live.other.example/s', method: 'GET', resourceType: 'other' })).toBe('unseen_cross_site_unsafe')
    expect(hostUnseenRule({ url: 'https://live.other.example/s', method: 'GET', resourceType: 'webSocket' })).toBe('unseen_cross_site_unsafe')
    expect(hostUnseenRule({ url: 'https://b.other.example/p', method: 'POST', resourceType: 'ping' })).toBe('unseen_cross_site_unsafe')
    expect(hostUnseenRule({ url: 'https://other.example/', method: 'GET', resourceType: 'mainFrame' })).toBe('pass')
  })
})
