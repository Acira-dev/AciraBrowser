// XP-2 (profiles audit): the "Not in your request" banner must not fire on ordinary phrasing, and must still fire for accounts / sites
// the person did not name. Table-driven over the pure matchers (siteNamedInText / accountNamedInText).
import { describe, expect, it } from 'vitest'
import { accountNamedInText, siteNamedInText } from '../../src/profiles/providers'

describe('siteNamedInText: ordinary phrasing names the site', () => {
  const named: Array<[string, string]> = [
    ['Check my Work Gmail inbox and summarise it', 'mail.google.com'],
    ['look in my work outlook for the invoice', 'outlook.office.com'],
    ['look in my work outlook for the invoice', 'outlook.live.com'],
    ['What is in randomdude@gmail.com inbox?', 'mail.google.com'],
    ['any mail for me on my hotmail?', 'outlook.live.com'],
    ['forward it from sam@outlook.com', 'outlook.office.com'],
    ['open my Google Calendar for tomorrow', 'calendar.google.com'],
    ['find the file in my google drive', 'drive.google.com'],
    ['check my OneDrive', 'onedrive.live.com'],
    ['what did she tweet? check my twitter', 'x.com'],
    ['read my yahoo mail', 'mail.yahoo.com'],
    ['check my icloud mail', 'www.icloud.com'],
    ['check my protonmail', 'mail.proton.me'],
    ['use my LinkedIn', 'www.linkedin.com'],
    ['go to mail.google.com and read', 'mail.google.com'],
    ['look at me@acme.com messages', 'mail.acme.com'],
    ['look at acme.com', 'portal.acme.com'],
    ['my GitHub notifications', 'github.com'],
  ]
  it.each(named)('"%s" names %s', (text, host) => {
    expect(siteNamedInText(text, host)).toBe(true)
  })

  const notNamed: Array<[string, string]> = [
    ['summarise my emails', 'mail.google.com'],
    ['check my Work account', 'mail.google.com'],
    ['read the news', 'outlook.office.com'],
    ['check the football teams in my diary', 'outlook.office.com'],
    ['I like apple pie', 'www.icloud.com'],
    ['look at randomdude@gmail.com', 'outlook.office.com'],
    ['check my gmail', 'evil-gmail-login.com'],
    ['check my gmail', 'bank.example.org'],
    ['', 'mail.google.com'],
    ['order a meta quest', 'www.facebook.com'],
    ['draw an x on the map', 'x.com'],
  ]
  it.each(notNamed)('"%s" does NOT name %s', (text, host) => {
    expect(siteNamedInText(text, host)).toBe(false)
  })
})

describe('accountNamedInText', () => {
  const work = { name: 'Work', email: 'riley@acme.example' }
  it.each([
    ['Check my Work Gmail inbox', 'Work', true],
    ['check riley@acme.example for the invoice', 'riley@acme.example', true],
    ['what is in randomdude@gmail.com inbox?', 'randomdude@gmail.com', true],
    ['summarise my inbox', 'Work', false],
    ['check my Personal calendar', 'Work', false],
    ['forward it to work', 'zz', true],
  ])('"%s" (hint %s) -> %s', (text, hint, expected) => {
    expect(accountNamedInText(text, work, hint)).toBe(expected)
  })
})
