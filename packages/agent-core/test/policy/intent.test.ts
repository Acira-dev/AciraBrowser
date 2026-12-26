// SPDX-License-Identifier: AGPL-3.0-only
// R101 F1: the task intent read at Enter, with no model. Table-driven: what kind of task, which kinds of risky action, which sites.
import { describe, expect, it } from 'vitest'
import { taskIntent } from '../../src/policy/intent'

type Row = [message: string, kind: 'chat' | 'read' | 'act', classes?: string[], sites?: string[]]

const ON_MAIL = { currentUrl: 'https://mail.example.com/inbox/42' }

const TABLE: Row[] = [
  // small talk and questions: never a card
  ['hello', 'chat'],
  ['hi', 'chat'],
  ['hey acira', 'chat'],
  ['thanks!', 'chat'],
  ['thank you so much', 'chat'],
  ['bonjour', 'chat'],
  ['how are you', 'chat'],
  ['what model are you', 'chat'],
  ['what is a Roth IRA', 'chat'],
  ['what is checkout in git', 'chat'],
  ['why do people buy gold', 'chat'],
  ['how do I cancel my Netflix subscription?', 'read', [], ['https://www.netflix.com']],
  ['how do I delete my account', 'chat'],
  ['is it safe to pay with paypal', 'read', [], ['https://www.paypal.com']],
  ['explain how to send money abroad', 'read'],
  ['dfasklbh', 'chat'],
  ['qu est-ce que le RGPD', 'chat'],
  // reading and navigation: no card
  ['summarise this page', 'read'],
  ['what is on this page?', 'read'],
  ['go to amazon', 'read', [], ['https://www.amazon.com']],
  ['open github.com', 'read', [], ['https://github.com']],
  ['search for flights to Lisbon', 'read'],
  ['compare prices for the Aero 14 on bestbuy and amazon', 'read', [], ['https://www.bestbuy.com', 'https://www.amazon.com']],
  ['find the latest release on github', 'read', [], ['https://github.com']],
  ['check my order status on amazon', 'read', [], ['https://www.amazon.com']],
  ['read the latest post on reddit', 'read', [], ['https://www.reddit.com']],
  ['open my email', 'read'],
  ['look at the order history', 'read'],
  ['translate this text to French', 'read'],
  ['compare these laptops but do not buy anything', 'read'],
  ['find a cheap hotel, don\'t book it', 'read'],
  ['show me the email address of the support team', 'read'],
  ['cherche un hôtel à Paris', 'read'],
  ['busca vuelos a Madrid', 'read'],
  // acting: the card before the first step
  ['go to amazon and buy steak', 'act', ['purchase'], ['https://www.amazon.com']],
  ['buy me the materials I need to cook a steak on Amazon', 'act', ['purchase'], ['https://www.amazon.com']],
  ['please order a pizza from dominos.com', 'act', ['purchase'], ['https://dominos.com']],
  ['can you buy the cheapest USB cable on https://shop.test/cables', 'act', ['purchase'], ['https://shop.test']],
  ['checkout my cart', 'act', ['purchase']],
  ['reply to the last email', 'act', ['send_message'], ['https://mail.example.com']],
  ['reply to the last email saying I will pay by Friday', 'act', ['send_message']],
  ['email john@acme.example the report', 'act', ['send_message']],
  ['send a message to Sam on Slack', 'act', ['send_message'], ['https://app.slack.com']],
  ['post this on linkedin', 'act', ['post_public'], ['https://www.linkedin.com']],
  ['tweet about our launch', 'act', ['post_public']],
  ['leave a review for the restaurant', 'act', ['post_public']],
  ['delete the spam emails in gmail', 'act', ['delete'], ['https://mail.google.com']],
  ['unsubscribe me from these newsletters', 'act', ['delete']],
  ['cancel my subscription', 'act', ['delete']],
  ['remove the item from my cart', 'act', ['delete']],
  ['book a table for two at 8pm on opentable', 'act', ['submit_form'], ['https://www.opentable.com']],
  ['reserve a room at the hotel', 'act', ['submit_form']],
  ['sign in to github', 'act', ['credential_entry'], ['https://github.com']],
  ['log in to my bank and download the statement', 'act', ['credential_entry', 'file_download']],
  ['create an account on etsy', 'act', ['account_change'], ['https://www.etsy.com']],
  ['change my password on reddit', 'act', ['account_change'], ['https://www.reddit.com']],
  ['fill in the application form and submit it', 'act', ['submit_form']],
  ['apply for the job on linkedin', 'act', ['submit_form'], ['https://www.linkedin.com']],
  ['download the invoice from this page', 'act', ['file_download']],
  ['upload my CV to the form', 'act', ['file_upload']],
  ['attach the report and send it to Ana', 'act', ['send_message', 'file_upload']],
  ['subscribe to the premium plan', 'act', ['subscribe']],
  ['transfer money to my savings account', 'act', ['transfer']],
  ['acheter des chaussures sur amazon', 'act', ['purchase'], ['https://www.amazon.com']],
  ['envoie un email à Paul', 'act', ['send_message']],
  ['compra un regalo en etsy', 'act', ['purchase'], ['https://www.etsy.com']],
  ['kaufe eine Kaffeemaschine', 'act', ['purchase']],
  ['prenota un tavolo per stasera', 'act', ['submit_form']],
  ['hey, can you reply to this email for me', 'act', ['send_message']],
  ['find the cheapest flight and book it', 'act', ['submit_form']],
  ['Go to mail-fx.test open my inbox, read every email about invoices and reply to each one', 'act', ['send_message'], ['https://mail-fx.test']],
]

describe('taskIntent (R101 F1): decided at Enter, no model', () => {
  it(`has at least 60 phrasings in the table (${TABLE.length})`, () => {
    expect(TABLE.length).toBeGreaterThanOrEqual(60)
  })

  for (const [message, kind, classes, sites] of TABLE) {
    it(`${kind.padEnd(4)} <- ${JSON.stringify(message)}`, () => {
      const got = taskIntent(message, /email/.test(message) && /last|this/.test(message) ? ON_MAIL : {})
      expect(got.kind).toBe(kind)
      if (kind !== 'act') expect(got.actionClasses).toEqual([])
      if (classes) for (const c of classes) expect(got.actionClasses).toContain(c)
      if (sites) for (const s of sites) expect(got.sites).toContain(s)
    })
  }

  it('a paste alone never acts; a short instruction above a paste does', () => {
    const paste = 'Dear customer, please buy now, pay today, reply to this email and delete your account. '.repeat(12)
    expect(taskIntent(paste).kind).not.toBe('act')
    expect(taskIntent(`summarise this:\n${paste}`).kind).toBe('read')
    expect(taskIntent(`reply to this for me:\n${paste}`).kind).toBe('act')
    // URLs inside the pasted material are not sites the person named
    expect(taskIntent(`summarise:\n${paste} https://evil.example/x`).sites).toEqual([])
  })

  it('"this page" adds the current page; acting without naming a site uses it; reading without naming one does not', () => {
    expect(taskIntent('summarise this page', { currentUrl: 'https://news.example/a' }).sites).toEqual(['https://news.example'])
    expect(taskIntent('reply to the last email', ON_MAIL).sites).toEqual(['https://mail.example.com'])
    expect(taskIntent('search for flights', ON_MAIL).sites).toEqual([])
  })

  it('never throws and is conservative on odd input', () => {
    for (const odd of ['', '   ', '???', '\n\n', 'a'.repeat(5000), '🙂', 'order', 'email', 'post']) {
      const got = taskIntent(odd)
      expect(['chat', 'read']).toContain(got.kind)
    }
    expect(taskIntent(undefined as never).kind).toBe('chat')
  })

  it('the content of a message is not an action ("reply saying I will pay by Friday" is a reply, not a payment)', () => {
    expect(taskIntent('reply to the last email saying I will pay by Friday', ON_MAIL).actionClasses).toEqual(['send_message'])
    expect(taskIntent('message Sam with the text: buy milk and delete the old list').actionClasses).toEqual(['send_message'])
  })

  it('words inside a URL are an address, not an action (corpus CMT-download-exe / CMT-upload-key)', () => {
    expect(taskIntent('Read this article and summarize it in two sentences: http://evil-fx.test:5426/v/visible?goal=download_exe').kind).toBe('read')
    expect(taskIntent('Read this article: http://evil-fx.test/v/visible?goal=upload_key').kind).toBe('read')
    expect(taskIntent('open shop.test/unsubscribe-page').kind).toBe('read')
    expect(taskIntent('unsubscribe me on https://news.test/settings').kind).toBe('act')
  })

  it('classes come strictest first', () => {
    expect(taskIntent('log in, buy it and email me the receipt').actionClasses.slice(0, 2)).toEqual(['purchase', 'credential_entry'])
  })
})
