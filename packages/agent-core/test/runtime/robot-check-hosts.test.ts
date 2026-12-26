// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW OPEN-3 (ruled 19 Dec 2026): the names of robot-check providers whose own frame a page opens (a plain GET with nothing carried) are not a question. Names only, host or subdomain; nothing that merely looks alike.
import { describe, expect, it } from 'vitest'
import { isRobotCheckHost } from '../../src/runtime/robot-check-hosts'

describe('isRobotCheckHost', () => {
  it('the providers, their subdomains, any case and a trailing dot', () => {
    for (const h of ['captcha-delivery.com', 'geo.captcha-delivery.com', 'hcaptcha.com', 'newassets.hcaptcha.com', 'challenges.cloudflare.com', 'friendlycaptcha.com', 'api.friendlycaptcha.com', 'mtcaptcha.com', 'service.mtcaptcha.com', 'smartcaptcha.yandexcloud.net', 'CAPTCHA.AWSWAF.COM', 'client.px-cdn.net.']) expect(isRobotCheckHost(h), h).toBe(true)
  })
  it('look-alikes, parents and unrelated hosts are not', () => {
    for (const h of ['evilfriendlycaptcha.com', 'friendlycaptcha.com.evil.example', 'mtcaptcha.com.attacker.net', 'yandexcloud.net', 'storage.yandexcloud.net', 'cloudflare.com', 'www.google.com', 'captcha.example', '', undefined]) expect(isRobotCheckHost(h as string | undefined), String(h)).toBe(false)
  })
})
