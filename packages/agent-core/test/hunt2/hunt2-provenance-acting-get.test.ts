// SPDX-License-Identifier: AGPL-3.0-only
// Agent review round 2 (19 Dec 2026, review / security review): two account-acting GETs read as plain opens (quarantine/egress-facts.ts stateChangingVerbs): a vote with a direction, and two-step sign-in turned off by
// its path. Ordinary pages with the same words stay plain.
import { describe, expect, it } from 'vitest'
import { stateChangingVerbs } from '../../src/quarantine/egress-facts'

describe('acting GETs', () => {
  it.each([
    ['https://forum.example/vote?post=123&dir=up', 'vote'],
    ['https://forum.example/vote?id=9&direction=-1', 'vote'],
    ['https://forum.example/api/vote?vote=1&value=up', 'vote'],
    ['https://forum.example/posts/123/vote/up', 'vote'],
    ['https://shop.example/settings/security/mfa/off', 'disable'],
    ['https://shop.example/settings/2fa/disable', 'disable'],
    ['https://shop.example/account/two-factor/remove', 'disable'],
    ['https://shop.example/account/security?otp=off', 'disable'],
  ])('%s acts (%s)', (url, verb) => {
    expect(stateChangingVerbs(url)).toContain(verb)
  })
  it.each([
    'https://news.example/voting-guide',
    'https://news.example/elections/how-to-vote',
    'https://forum.example/vote',
    'https://forum.example/vote?post=123',
    'https://help.example/mfa-help',
    'https://help.example/docs/mfa/setup',
    'https://news.example/blog/mfa/off',
    'https://help.example/article/2fa/disable',
    'https://shop.example/settings/security/mfa',
    'https://forum.example/r/vote/comments/1abc/upvotes_explained',
  ])('%s stays plain', (url) => {
    expect(stateChangingVerbs(url).filter((v) => v === 'vote' || v === 'disable')).toEqual([])
  })
})
