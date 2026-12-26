// SPDX-License-Identifier: AGPL-3.0-only
// What the smart nudges recognise: app names in the person's own words, whole words only, and ordinary words that are also app names
// (a notion, linear regression, some slack, granola) only in an app-like context.
import { describe, expect, it } from 'vitest'
import { APP_RULES, MAX_PER_TASK } from '../../src/mcp/integrations/nudge'

const hits = (text: string): string[] => APP_RULES.filter((r) => r.match.test(text)).map((r) => r.id)

describe('nudge matching', () => {
  it('finds the apps the exemplars name', () => {
    expect(hits('check my Notion for the roadmap')).toEqual(['notion'])
    expect(hits('add this to my Google Calendar')).toEqual(['google_calendar'])
    expect(hits('Search my Gmail for the invoice')).toEqual(['gmail'])
    expect(hits('post the summary in Slack')).toEqual(['slack'])
    expect(hits('open Linear and list my issues')).toEqual(['linear'])
    expect(hits('update the Salesforce opportunity')).toEqual(['salesforce'])
    expect(hits('read my Outlook mail')).toEqual(['outlook'])
    expect(hits('read my Outlook calendar for tomorrow')).toEqual(expect.arrayContaining(['outlook_calendar']))
    expect(hits('upload it to OneDrive')).toEqual(['onedrive'])
    expect(hits('create a GitHub issue')).toEqual(['github'])
  })

  it('does not fire on ordinary words, names inside longer words, or no app at all', () => {
    for (const t of [
      'what is the weather in Lyon tomorrow',
      'explain linear regression',
      'I have a notion that it will rain',
      'cut me some slack',
      'I love granola for breakfast',
      'a notional amount and linearity',
      'meet me on Monday',
      'a sentry on duty at the gate',
      'a striped shirt',
      'notionally speaking',
    ]) expect(hits(t)).toEqual([])
  })

  it('app-like context counts for the ambiguous names', () => {
    for (const t of ['check my Linear issues', 'the Linear roadmap', 'ask Slack', 'open Granola notes', 'update my Notion', 'Stripe payments for last week', 'Sentry errors today']) expect(hits(t).length, t).toBeGreaterThan(0)
  })

  // FIX19 (RULED 10 Dec 2026 by the team): a mention that is part of a web address or host name is a place to browse, not a request for the app's connector. The rule is on the SHAPE of the token
  // (a URL, www., a dot-separated host with or without a path), never on a list of sites.
  it('an app named inside a web address or host name does not count; the app named as an app still does', () => {
    for (const t of [
      'open the README on github.com/psf/requests',
      'open the README on https://github.com/psf/requests',
      'https://github.com/psf/requests/blob/main/README.md',
      'go to www.github.com and sign out',
      'clone git@github.com:psf/requests.git',
      'read docs.github.com/en/actions',
      'open slack.com/apps and look at the pricing',
      'check https://app.slack.com/client/T0123',
      'read notion.so/my-page',
      'open linear.app/team/issues',
      'look at stripe.com/pricing',
      'mail bob@gmail.com about it',
    ]) expect(hits(t), t).toEqual([])
    expect(hits('create a GitHub issue for this')).toEqual(['github'])
    expect(hits('create a GitHub issue for this, see github.com/psf/requests')).toEqual(['github'])
    expect(hits('post it to Slack. Then open slack.com/apps')).toEqual(['slack'])
    expect(hits('update my Notion, not notion.so/other')).toEqual(['notion'])
    expect(hits('open Linear and list my issues')).toEqual(['linear'])
    expect(hits('check the Stripe payments from last week')).toEqual(['stripe'])
  })

  it('a sentence that ends on the app\'s name is not a host name', () => {
    expect(hits('post the summary to Slack.')).toEqual(['slack'])
    expect(hits('Open GitHub. Then read the README')).toEqual(['github'])
    expect(hits('I use e.g. GitHub or i.e. Jira')).toEqual(['github', 'atlassian'])
  })

  it('the cap per task is two', () => {
    expect(MAX_PER_TASK).toBe(2)
  })
})
