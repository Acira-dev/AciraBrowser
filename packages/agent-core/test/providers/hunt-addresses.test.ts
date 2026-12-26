// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 agent review (providers area): where a model address may point. A key is sent to it, and Local-only mode trusts "on this computer or my own network" to keep pages from leaving. A NAME that merely
// starts with numbers that look private (10.evil.example) is a public host and must be treated as one. Pure functions: no network.
import { describe, expect, it } from 'vitest'
import type { ResolvedProvider } from '../../src/contracts'
import { isLocalOrPrivateHost, isMetadataHost, providerUrlProblem } from '../../src/providers/base-url'
import { buildChain, isLocalOnlyAllowed } from '../../src/providers/fallback'
import { isLoopbackUrl } from '../../src/providers/stall-guard'

const compat = (baseUrl: string): ResolvedProvider => ({ id: 'c', kind: 'openai-compatible', model: 'm', apiKey: 'k', baseUrl })

describe('a name that only LOOKS like a private address is a public host', () => {
  const lookalikes = ['127.0.0.1.evil.example', '10.evil.example', '192.168.evil.example', '172.16.evil.example', '172.31.evil.example', '100.64.evil.example', '10.0.0.1.attacker.example', '127.evil.example']
  it.each(lookalikes)('%s is not "this computer or my own network"', (host) => {
    expect(isLocalOrPrivateHost(host)).toBe(false)
    expect(providerUrlProblem(`http://${host}/v1`)).toMatch(/https:\/\//)
    expect(isLocalOnlyAllowed(compat(`http://${host}/v1`))).toBe(false)
    expect(isLocalOnlyAllowed(compat(`https://${host}/v1`))).toBe(false)
    expect(buildChain([compat(`http://${host}/v1`)], { localOnly: true })).toHaveLength(0)
  })

  it('the real private addresses still count', () => {
    for (const host of ['127.0.0.1', '127.1.2.3', '10.0.0.5', '192.168.1.20', '172.16.0.1', '172.31.255.255', '100.64.0.1', 'localhost', 'my-mac', 'box.local', 'host.ts.net', '[::1]', '[fd12:3456::1]']) {
      expect(isLocalOrPrivateHost(host)).toBe(true)
      expect(providerUrlProblem(`http://${host}:11434/v1`)).toBeUndefined()
    }
    expect(isLocalOnlyAllowed(compat('http://192.168.1.20:8080/v1'))).toBe(true)
    expect(isLocalOnlyAllowed(compat('http://localhost:1234/v1'))).toBe(true)
  })

  it('just outside the private ranges is public', () => {
    for (const host of ['172.15.0.1', '172.32.0.1', '100.63.0.1', '100.128.0.1', '11.0.0.1', '192.169.0.1', '128.0.0.1']) {
      expect(isLocalOrPrivateHost(host)).toBe(false)
      expect(providerUrlProblem(`http://${host}/v1`)).toBeDefined()
    }
  })

  it('a stalled local model is only given the longer wait when it really is on this computer', () => {
    expect(isLoopbackUrl('http://127.0.0.1:11434/v1')).toBe(true)
    expect(isLoopbackUrl('http://127.0.0.1.evil.example/v1')).toBe(false)
  })
})

describe('the cloud-metadata block cannot be walked around', () => {
  const hidden = [
    'http://169.254.169.254/latest',
    'https://169.254.169.254/',
    'http://[::ffff:169.254.169.254]/',
    'https://[::ffff:a9fe:a9fe]/',
    'http://2852039166/',
    'http://0xA9FEA9FE/',
    'http://0251.0376.0251.0376/',
    'http://169.254.169.254./',
    'https://METADATA.GOOGLE.INTERNAL/',
    'https://metadata.google.internal./computeMetadata/v1',
    'http://[fd00:ec2::254]/',
    'http://[fe80::1]/',
    'http://100.100.100.200/',
    'http://168.63.129.16/',
  ]
  it.each(hidden)('%s is refused', (url) => {
    expect(providerUrlProblem(url)).toMatch(/metadata/)
  })

  it('a credential in the address is refused, whatever else is in it', () => {
    expect(providerUrlProblem('https://user:pw@api.example.com/v1')).toMatch(/key or password/)
    expect(providerUrlProblem('https://:pw@api.example.com/v1')).toMatch(/key or password/)
    expect(providerUrlProblem('https://user@api.example.com/v1')).toMatch(/key or password/)
  })

  it('other schemes and garbage are refused with a plain sentence that does not repeat the address', () => {
    for (const raw of ['ftp://example.com', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/plain,hi', 'not a url', '', '//example.com', 'https://']) {
      const p = providerUrlProblem(raw)
      expect(p, raw).toBeDefined()
      if (raw) expect(p).not.toContain(raw)
    }
  })

  it('isMetadataHost reads every spelling the URL parser leaves', () => {
    expect(isMetadataHost('::ffff:a9fe:a9fe')).toBe(true)
    expect(isMetadataHost('[::ffff:a9fe:a9fe]')).toBe(true)
    expect(isMetadataHost('example.com')).toBe(false)
  })
})
