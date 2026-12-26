// SPDX-License-Identifier: AGPL-3.0-only
// RULED 29 Nov 2026 by the team: the bare home of a platform that also hosts user content is a quiet bare origin when every host label is plain structure; anything with a path, a
// non-structural label, an IP, a shortener, a punycode name or a private-suffix tenant keeps its treatment.
import { describe, expect, it } from 'vitest'
import { hostDataLabels } from '../../src/quarantine/host-shape'
import { unquietHostKind } from '../../src/quarantine/bare-home'

describe('bare home of a user-content platform', () => {
  it('drive / docs homes are user-content hosts whose labels are all plain structure', () => {
    for (const u of ['https://drive.google.com/', 'https://docs.google.com/']) {
      expect(unquietHostKind(u), u).toBe('user_content')
      expect(hostDataLabels(new URL(u)), u).toBe('')
    }
  })
  it('a tenant of a private suffix, an IP and a punycode name stay unquiet kinds of their own (the ruling does not reach them)', () => {
    expect(unquietHostKind('https://alice.github.io/')).toBe('platform_tenant')
    expect(unquietHostKind('http://203.0.113.9/')).toBe('ip')
    expect(unquietHostKind('https://xn--e1afmkfd.test/')).toBe('punycode')
  })
})
