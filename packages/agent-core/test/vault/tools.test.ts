// SPDX-License-Identifier: AGPL-3.0-only
// Model-facing vault tools with a fake host: ids come from the list, refs resolve to facts, run() only ever
// hands the host an opaque item id + approved targets and returns {filled:true}.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TargetFacts, ToolContext, VaultItemMeta } from '../../src/contracts'

vi.mock('../../src/tools/facts', () => ({ resolveTargetFacts: vi.fn(), targetFor: vi.fn() }))
// VAULT4: the fake host has no page text; a card fill needs a readable order total (never "unknown, so go"), so the order reading is stubbed
vi.mock('../../src/vault/card-guard-run', async (orig) => {
  const real = await orig<typeof import('../../src/vault/card-guard-run')>()
  return { ...real, readOrder: vi.fn(async (_ctx: unknown, tab: { url: string }) => ({ merchant: real.merchantOf(tab.url), totalMinor: 5400, currency: 'USD', display: '$54.00' })) }
})

import { resolveTargetFacts } from '../../src/tools/facts'
import {
  fillSavedCardTool,
  fillSavedLoginTool,
  isUserPickedFile,
  listSavedCardsTool,
  listSavedLoginsTool,
  requestFileTool,
  resetVaultSessions,
  vaultTools,
} from '../../src/vault'

const resolve = vi.mocked(resolveTargetFacts)
const LOGIN_ID = 'a'.repeat(32)
const CARD_ID = 'b'.repeat(32)
const items: VaultItemMeta[] = [
  { itemId: LOGIN_ID, revision: 3, kind: 'login', origin: 'http://login.localhost:3000', usernameMasked: 'car...@example.test' },
  { itemId: CARD_ID, revision: 2, kind: 'card', last4: '4242', brand: 'Visa', expired: false },
]

function field(over: Partial<TargetFacts>): TargetFacts {
  return { ref: 'e1', role: 'textbox', name: '', tagName: 'input', inputType: 'text', backendNodeId: 1, isCredentialField: false, isPaymentField: false, documentId: 'F:L', frameId: 'F', frameUrl: 'http://login.localhost:3000/', ...over }
}

function makeCtx(opts: { url?: string } = {}) {
  const tab = { tabId: 't1', profileId: 'p1', url: opts.url ?? 'http://login.localhost:3000/', title: 'Login', visible: true, claim: { runId: 'r1', workerId: 'w1', mode: 'owned' as const } }
  const fill = vi.fn(async (_req: any, _signal: AbortSignal) => ({ ok: true as const, delivery: 'done' as const, data: { filled: true as const } }))
  const list = vi.fn(async (_profileId: string, _origin?: string) => items)
  const host = {
    listProfiles: async () => [
      { profileId: 'p1', name: 'Work', email: 'me@work.test', isDefault: true, restricted: false },
      { profileId: 'p2', name: 'Secret', isDefault: false, restricted: true },
    ],
    activeProfileId: async () => 'p1',
    listTabs: async () => [tab],
    getTab: async (id: string) => (id === 't1' ? tab : undefined),
    openFileDialog: vi.fn(async () => ['C:\\Users\\x\\report.pdf']),
    vault: { list, fill },
  }
  // siteNamed: the person's request names these fixture sites (the NEW-E listing gate has its own tests in list-gate.test.ts)
  const ctx = { host, runId: 'r1', workerId: 'w1', signal: new AbortController().signal, canUseTab: () => true, claimTab: () => {}, siteNamed: () => true } as unknown as ToolContext
  return { ctx, tab, fill, list, host }
}

beforeEach(() => {
  resetVaultSessions()
  resolve.mockReset()
})

describe('tool surface', () => {
  it('exposes the vault tools with strict schemas and no secret-carrying argument', () => {
    expect(vaultTools.map((t) => t.name)).toEqual([
      'list_saved_logins',
      'list_saved_cards',
      'fill_saved_login',
      'fill_saved_totp',
      'fill_saved_card',
      'fill_generated_password',
      'save_generated_password',
      'request_file',
      'fill_mailed_code',
      'open_mailed_link',
    ])
    for (const tool of vaultTools) {
      expect(tool.inputSchema.safeParse({ password: 'x', itemId: LOGIN_ID, passwordRef: 'e1', numberRef: 'e1' }).success).toBe(false)
    }
    expect(fillSavedLoginTool.inputSchema.safeParse({ itemId: LOGIN_ID, passwordRef: 'e2', usernameRef: 'e1' }).success).toBe(true)
    expect(fillSavedLoginTool.inputSchema.safeParse({ itemId: 'not-hex', passwordRef: 'e2' }).success).toBe(false)
    expect(fillSavedLoginTool.inputSchema.safeParse({ itemId: LOGIN_ID, passwordRef: 'text' }).success).toBe(false)
    expect(fillSavedCardTool.inputSchema.safeParse({ itemId: CARD_ID, numberRef: 'e1', expRef: 'e2', expMonthRef: 'e3' }).success).toBe(false)
    expect(fillSavedCardTool.inputSchema.safeParse({ itemId: CARD_ID, numberRef: 'e1', expMonthRef: 'e3', expYearRef: 'e4' }).success).toBe(true)
  })
})

describe('list tools', () => {
  it('list_saved_logins returns masked items and a text for the model', async () => {
    const { ctx, list } = makeCtx()
    const facts = await listSavedLoginsTool.facts(ctx, { site: 'login.localhost:3000' })
    expect(facts).toMatchObject({ tool: 'list_saved_logins', kind: 'meta', effect: 'read', profileId: 'p1' })
    const result = await listSavedLoginsTool.run(ctx, { site: 'login.localhost:3000' }, facts)
    expect(result.ok).toBe(true)
    expect(list).toHaveBeenCalledWith('p1', 'https://login.localhost:3000')
    if (result.ok) {
      expect((result.data as any).items).toHaveLength(1)
      expect((result.data as any).text).toContain('car...@example.test')
      expect(JSON.stringify(result.data)).not.toMatch(/password/i)
    }
  })

  it('without "site" the listing is about the current page only, never every saved site', async () => {
    const { ctx, list } = makeCtx({ url: 'https://www.shop.test/cart?x=1' })
    const facts = await listSavedLoginsTool.facts(ctx, {})
    await listSavedLoginsTool.run(ctx, {}, facts)
    expect(list).toHaveBeenCalledWith('p1', 'https://www.shop.test')
    list.mockResolvedValueOnce([])
    const empty = await listSavedLoginsTool.run(ctx, {}, facts)
    expect(empty.ok && (empty.data as any).text).toBe('No saved login for www.shop.test.')
  })

  it('without "site" and without a web page it asks for a site instead of listing everything', async () => {
    const { ctx } = makeCtx({ url: 'about:blank' })
    await expect(listSavedLoginsTool.facts(ctx, {})).rejects.toMatchObject({ code: 'invalid_args' })
  })

  it('list_saved_cards lists brand, last4 and expired only', async () => {
    const { ctx } = makeCtx()
    const facts = await listSavedCardsTool.facts(ctx, {})
    const result = await listSavedCardsTool.run(ctx, {}, facts)
    expect(result.ok && (result.data as any).items[0]).toMatchObject({ kind: 'card', last4: '4242', brand: 'Visa' })
  })

  it('resolves an account by name or email and refuses a restricted profile', async () => {
    const { ctx } = makeCtx()
    expect(await listSavedLoginsTool.facts(ctx, { account: 'work' })).toMatchObject({ profileId: 'p1' })
    expect(await listSavedLoginsTool.facts(ctx, { account: 'me@work.test' })).toMatchObject({ profileId: 'p1' })
    await expect(listSavedLoginsTool.facts(ctx, { account: 'Secret' })).rejects.toMatchObject({ code: 'blocked_by_policy' })
    await expect(listSavedLoginsTool.facts(ctx, { account: 'nobody' })).rejects.toMatchObject({ code: 'invalid_args' })
  })

  it('maps a denied unlock to a tool error, not a throw', async () => {
    const { ctx, list } = makeCtx()
    list.mockRejectedValueOnce(Object.assign(new Error('Windows Hello did not unlock the vault.'), { name: 'CdpToolError', code: 'denied_by_user', retryable: false }))
    const facts = await listSavedLoginsTool.facts(ctx, {})
    const result = await listSavedLoginsTool.run(ctx, {}, facts)
    expect(result.ok).toBe(false)
  })
})

async function listFirst(ctx: ToolContext) {
  const facts = await listSavedLoginsTool.facts(ctx, {})
  await listSavedLoginsTool.run(ctx, {}, facts)
  const cardFacts = await listSavedCardsTool.facts(ctx, {})
  await listSavedCardsTool.run(ctx, {}, cardFacts)
}

describe('fill_saved_login', () => {
  const args = { itemId: LOGIN_ID, usernameRef: 'e1', passwordRef: 'e2' }
  const user = field({ ref: 'e1', backendNodeId: 11, inputType: 'email' })
  const pass = field({ ref: 'e2', backendNodeId: 12, inputType: 'password', isCredentialField: true })

  it('refuses an id the model did not get from the list', async () => {
    const { ctx } = makeCtx()
    await expect(fillSavedLoginTool.facts(ctx, args)).rejects.toMatchObject({ code: 'invalid_args' })
  })

  it('builds facts bound to the item revision, with masked label and no text values', async () => {
    const { ctx } = makeCtx()
    await listFirst(ctx)
    resolve.mockImplementation(async (_c, _t, ref) => (ref === 'e1' ? user : pass))
    const facts: any = await fillSavedLoginTool.facts(ctx, args)
    expect(facts).toMatchObject({ tool: 'fill_saved_login', kind: 'vault_fill', effect: 'write', tabId: 't1', profileId: 'p1', origin: 'http://login.localhost:3000' })
    expect(facts.target.backendNodeId).toBe(12)
    expect(facts.vault).toEqual({ itemId: LOGIN_ID, revision: 3, kind: 'login', label: 'car...@example.test on login.localhost:3000' })
    expect(facts.fields.every((f: any) => f.text === '')).toBe(true)
  })

  it('refuses on a different website before anything is asked', async () => {
    const { ctx } = makeCtx({ url: 'http://evil.localhost:3000/' })
    await listFirst(ctx)
    resolve.mockImplementation(async (_c, _t, ref) => (ref === 'e1' ? user : pass))
    await expect(fillSavedLoginTool.facts(ctx, args)).rejects.toMatchObject({ code: 'blocked_by_policy' })
  })

  it('refuses a non-password ref, an OTP field and a field inside another origin\'s frame', async () => {
    const { ctx } = makeCtx()
    await listFirst(ctx)
    resolve.mockImplementation(async (_c, _t, ref) => (ref === 'e1' ? user : field({ ref: 'e2', inputType: 'text' })))
    await expect(fillSavedLoginTool.facts(ctx, args)).rejects.toMatchObject({ code: 'invalid_args' })
    resolve.mockImplementation(async (_c, _t, ref) => (ref === 'e1' ? user : field({ ref: 'e2', inputType: 'text', autocomplete: 'one-time-code', isOtpField: true, isCredentialField: true })))
    await expect(fillSavedLoginTool.facts(ctx, args)).rejects.toThrow(/one-time code/)
    resolve.mockImplementation(async (_c, _t, ref) => (ref === 'e1' ? user : { ...pass, frameUrl: 'http://pay.localhost:3000/frame' }))
    await expect(fillSavedLoginTool.facts(ctx, args)).rejects.toMatchObject({ code: 'blocked_by_policy' })
  })

  it('run hands the host an opaque item and the approved targets, returns {filled:true} only', async () => {
    const { ctx, fill } = makeCtx()
    await listFirst(ctx)
    resolve.mockImplementation(async (_c, _t, ref) => (ref === 'e1' ? user : pass))
    const facts = await fillSavedLoginTool.facts(ctx, args)
    const result = await fillSavedLoginTool.run(ctx, args, facts)
    expect(result).toMatchObject({ ok: true, delivery: 'done', data: { filled: true } })
    const req = fill.mock.calls[0]![0]
    expect(req).toMatchObject({ runId: 'r1', tabId: 't1', profileId: 'p1', itemId: LOGIN_ID, revision: 3 })
    expect(req.fields.map((f: any) => f.part)).toEqual(['username', 'password'])
    expect(Object.keys(req).sort()).toEqual(['display', 'fields', 'itemId', 'profileId', 'revision', 'runId', 'tabId'])
    expect(req.display).toMatch(/^Sign in to login\.localhost:3000 as /) // what the Windows Hello box says it approves: masked text only
    expect(req.display).not.toMatch(/carol\.fixture@/)
    expect(JSON.stringify(result)).not.toMatch(/Pw-|carol\.fixture@/)
  })

  it('run refuses when a field moved after the approval, and when the page changed', async () => {
    const { ctx, fill, tab } = makeCtx()
    await listFirst(ctx)
    resolve.mockImplementation(async (_c, _t, ref) => (ref === 'e1' ? user : pass))
    const facts = await fillSavedLoginTool.facts(ctx, args)
    resolve.mockImplementation(async (_c, _t, ref) => (ref === 'e1' ? user : { ...pass, backendNodeId: 99 }))
    expect(await fillSavedLoginTool.run(ctx, args, facts)).toMatchObject({ ok: false, code: 'target_changed', delivery: 'not_sent' })
    resolve.mockImplementation(async (_c, _t, ref) => (ref === 'e1' ? user : pass))
    tab.url = 'http://login.localhost:3000/other-page'
    expect(await fillSavedLoginTool.run(ctx, args, facts)).toMatchObject({ ok: false, code: 'target_changed' })
    expect(fill).not.toHaveBeenCalled()
  })

  it('passes a host error through (fixed text, delivery preserved)', async () => {
    const { ctx, fill } = makeCtx()
    await listFirst(ctx)
    resolve.mockImplementation(async (_c, _t, ref) => (ref === 'e1' ? user : pass))
    const facts = await fillSavedLoginTool.facts(ctx, args)
    fill.mockResolvedValueOnce({ ok: false, delivery: 'unknown', code: 'target_changed', message: 'The page changed.', retryable: false } as any)
    expect(await fillSavedLoginTool.run(ctx, args, facts)).toMatchObject({ ok: false, delivery: 'unknown', code: 'target_changed' })
  })
})

describe('fill_saved_card', () => {
  const iframeUrl = 'http://pay.localhost:3000/card'
  const num = field({ ref: 'e5', backendNodeId: 21, autocomplete: 'cc-number', isPaymentField: true, frameUrl: iframeUrl, frameId: 'PAY' })
  const name = field({ ref: 'e6', backendNodeId: 22, autocomplete: 'cc-name', isPaymentField: true, frameUrl: iframeUrl, frameId: 'PAY' })
  const exp = field({ ref: 'e7', backendNodeId: 23, autocomplete: 'cc-exp', isPaymentField: true, frameUrl: iframeUrl, frameId: 'PAY' })
  const month = field({ ref: 'e8', backendNodeId: 24, tagName: 'select', inputType: undefined, autocomplete: 'cc-exp-month', isPaymentField: true, frameUrl: iframeUrl, frameId: 'PAY' })
  const cvc = field({ ref: 'e9', backendNodeId: 25, autocomplete: 'cc-csc', isPaymentField: true, frameUrl: iframeUrl, frameId: 'PAY' })
  const byRef: Record<string, TargetFacts> = { e5: num, e6: name, e7: exp, e8: month, e9: cvc }
  const withTab = () => makeCtx({ url: 'http://shop.localhost:3000/checkout' })

  it('facts carry the masked label and the payment frame origin; run fills number, name and expiry', async () => {
    const { ctx, fill } = withTab()
    await listFirst(ctx)
    resolve.mockImplementation(async (_c, _t, ref) => byRef[ref]!)
    const args = { itemId: CARD_ID, numberRef: 'e5', nameRef: 'e6', expRef: 'e7' }
    const facts: any = await fillSavedCardTool.facts(ctx, args)
    expect(facts.vault).toEqual({ itemId: CARD_ID, revision: 2, kind: 'card', label: 'Visa ending 4242', frameOrigin: 'http://pay.localhost:3000', order: { merchant: 'shop.localhost', totalMinor: 5400, currency: 'USD', display: '$54.00' } })
    expect(facts.origin).toBe('http://shop.localhost:3000')
    const result = await fillSavedCardTool.run(ctx, args, facts)
    expect(result).toMatchObject({ ok: true, data: { filled: true } })
    expect(fill.mock.calls[0]![0].fields.map((f: any) => f.part)).toEqual(['card_number', 'card_name', 'card_exp'])
  })

  it('refuses the CVC field and a ref whose autocomplete does not match the part', async () => {
    const { ctx } = withTab()
    await listFirst(ctx)
    resolve.mockImplementation(async (_c, _t, ref) => byRef[ref]!)
    await expect(fillSavedCardTool.facts(ctx, { itemId: CARD_ID, numberRef: 'e9' })).rejects.toMatchObject({ code: 'blocked_by_policy', message: expect.stringMatching(/security code \(CVV\)/) })
    await expect(fillSavedCardTool.facts(ctx, { itemId: CARD_ID, numberRef: 'e5', nameRef: 'e7' })).rejects.toThrow(/cc-name/)
    await expect(fillSavedCardTool.facts(ctx, { itemId: CARD_ID, numberRef: 'e5', expMonthRef: 'e8', expYearRef: 'e7' })).rejects.toThrow(/cc-exp-year/)
  })

  describe('hosted fields without autocomplete (identified by their own label)', () => {
    const origin = 'http://pay.localhost:3000'
    const hosted = (over: Partial<TargetFacts>): TargetFacts => field({ tagName: 'input', inputType: 'tel', autocomplete: undefined, isPaymentField: true, frameUrl: `${origin}/f`, frameId: 'PAY', ...over })
    const targets: Record<string, TargetFacts> = {
      h1: hosted({ ref: 'h1', backendNodeId: 31, name: 'Card number' }),
      h2: hosted({ ref: 'h2', backendNodeId: 32, name: 'Expiry date' }),
      h3: hosted({ ref: 'h3', backendNodeId: 33, name: 'Security code' }),
      h4: hosted({ ref: 'h4', backendNodeId: 34, name: 'Gift card number' }),
      h5: hosted({ ref: 'h5', backendNodeId: 35, name: 'Reference', isPaymentField: false }),
      h10: hosted({ ref: 'h10', backendNodeId: 40, name: '•••• •••• •••• ••••' }),
      h6: hosted({ ref: 'h6', backendNodeId: 36, name: 'Card number', isPaymentField: false }),
      h7: hosted({ ref: 'h7', backendNodeId: 37, name: 'Expiry date', frameUrl: 'http://evil.localhost:3000/e' }),
      h8: field({ ref: 'h8', backendNodeId: 38, name: 'Name on card', isPaymentField: true, frameUrl: 'http://shop.localhost:3000/checkout' }),
      h9: hosted({ ref: 'h9', backendNodeId: 39, name: 'Cardholder name', frameUrl: 'http://tracker.localhost:3000/x' }),
    }
    const setupHosted = async () => {
      const made = withTab()
      await listFirst(made.ctx)
      resolve.mockImplementation(async (_c, _t, ref) => targets[ref] ?? byRef[ref]!)
      return made
    }

    it('accepts a card number and an expiry named by their labels, and a name in the top page', async () => {
      const { ctx } = await setupHosted()
      const facts: any = await fillSavedCardTool.facts(ctx, { itemId: CARD_ID, numberRef: 'h1', expRef: 'h2', nameRef: 'h8' })
      expect(facts.vault).toMatchObject({ kind: 'card', label: 'Visa ending 4242', frameOrigin: origin })
      expect(facts.fields.map((f: any) => f.target.backendNodeId)).toEqual([31, 38, 32])
    })

    it('a field with no readable label that A sees as a payment field is left to the live check in the vault', async () => {
      const { ctx } = await setupHosted()
      await expect(fillSavedCardTool.facts(ctx, { itemId: CARD_ID, numberRef: 'h10' })).resolves.toBeTruthy()
    })

    it('refuses a security code by name, a gift card, an unlabelled field, and a field A does not see as a payment field', async () => {
      const { ctx } = await setupHosted()
      await expect(fillSavedCardTool.facts(ctx, { itemId: CARD_ID, numberRef: 'h3' })).rejects.toMatchObject({ code: 'blocked_by_policy' })
      await expect(fillSavedCardTool.facts(ctx, { itemId: CARD_ID, numberRef: 'h4' })).rejects.toMatchObject({ code: 'invalid_args' })
      await expect(fillSavedCardTool.facts(ctx, { itemId: CARD_ID, numberRef: 'h5' })).rejects.toMatchObject({ code: 'invalid_args' })
      await expect(fillSavedCardTool.facts(ctx, { itemId: CARD_ID, numberRef: 'h6' })).rejects.toMatchObject({ code: 'invalid_args' })
    })

    it('refuses a card split across sites and a name in a third-party frame', async () => {
      const { ctx } = await setupHosted()
      await expect(fillSavedCardTool.facts(ctx, { itemId: CARD_ID, numberRef: 'h1', expRef: 'h7' })).rejects.toMatchObject({ code: 'blocked_by_policy', message: expect.stringMatching(/different sites/) })
      await expect(fillSavedCardTool.facts(ctx, { itemId: CARD_ID, numberRef: 'h1', nameRef: 'h9' })).rejects.toMatchObject({ code: 'blocked_by_policy', message: expect.stringMatching(/another site/) })
    })
  })

  it('accepts a <select> for the expiry month only', async () => {
    const { ctx } = withTab()
    await listFirst(ctx)
    resolve.mockImplementation(async (_c, _t, ref) => byRef[ref]!)
    await expect(fillSavedCardTool.facts(ctx, { itemId: CARD_ID, numberRef: 'e5', expMonthRef: 'e8' })).resolves.toBeTruthy()
    resolve.mockImplementation(async (_c, _t, ref) => (ref === 'e5' ? { ...num, tagName: 'select', inputType: undefined } : byRef[ref]!))
    await expect(fillSavedCardTool.facts(ctx, { itemId: CARD_ID, numberRef: 'e5' })).rejects.toMatchObject({ code: 'invalid_args' })
  })

  it('refuses an expired saved card and a login id', async () => {
    const { ctx } = withTab()
    await listFirst(ctx)
    resolve.mockImplementation(async (_c, _t, ref) => byRef[ref]!)
    await expect(fillSavedCardTool.facts(ctx, { itemId: LOGIN_ID, numberRef: 'e5' })).rejects.toThrow(/login, not a card/)
    ;(ctx.host.vault.list as any).mockResolvedValueOnce([{ ...items[1]!, expired: true }])
    const f = await listSavedCardsTool.facts(ctx, {})
    await listSavedCardsTool.run(ctx, {}, f)
    await expect(fillSavedCardTool.facts(ctx, { itemId: CARD_ID, numberRef: 'e5' })).rejects.toMatchObject({ code: 'blocked_by_policy' })
  })
})

describe('request_file', () => {
  it('opens the picker with a fixed title and records the chosen files for this run', async () => {
    const { ctx, host } = makeCtx()
    const facts = await requestFileTool.facts(ctx, {})
    expect(facts).toMatchObject({ tool: 'request_file', kind: 'meta', effect: 'read' })
    const result = await requestFileTool.run(ctx, { multiple: false }, facts)
    expect(host.openFileDialog).toHaveBeenCalledWith({ title: 'Choose a file for Acira', multiple: false })
    expect(result.ok && (result.data as any).files[0]).toEqual({ path: 'C:\\Users\\x\\report.pdf', name: 'report.pdf' })
    expect(isUserPickedFile('r1', 'c:/users/x/REPORT.pdf')).toBe(true)
    expect(isUserPickedFile('r1', 'C:\\Users\\x\\other.pdf')).toBe(false)
    expect(isUserPickedFile('r2', 'C:\\Users\\x\\report.pdf')).toBe(false)
  })

  it('an empty choice is a normal empty result', async () => {
    const { ctx, host } = makeCtx()
    host.openFileDialog.mockResolvedValueOnce([])
    const result = await requestFileTool.run(ctx, {}, await requestFileTool.facts(ctx, {}))
    expect(result).toMatchObject({ ok: true, data: { files: [] } })
  })
})

describe('the item id is optional when only one item was listed (dogfood T4: the model asked the PERSON for an itemId)', () => {
  const cardArgs = { numberRef: 'e20', expRef: 'e22' }
  const number = field({ ref: 'e20', backendNodeId: 20, autocomplete: 'cc-number', isPaymentField: true, name: 'Card number' })
  const exp = field({ ref: 'e22', backendNodeId: 22, autocomplete: 'cc-exp', isPaymentField: true, name: 'Expiry' })

  it('fill_saved_card without an id uses the ONE card that was listed, and the approval is bound to that card', async () => {
    const { ctx } = makeCtx({ url: 'http://shop.localhost:3000/checkout' })
    await listFirst(ctx)
    resolve.mockImplementation(async (_c, _t, ref) => ({ ...(ref === 'e20' ? number : exp), frameUrl: 'http://shop.localhost:3000/checkout' }))
    const facts: any = await fillSavedCardTool.facts(ctx, cardArgs as never)
    expect(facts.vault).toMatchObject({ itemId: CARD_ID, revision: 2, kind: 'card' })
  })

  it('no card listed yet: an error in tool terms (call the list tool), never a question for the person', async () => {
    const { ctx } = makeCtx({ url: 'http://shop.localhost:3000/checkout' })
    const e: any = await fillSavedCardTool.facts(ctx, cardArgs as never).catch((x) => x)
    expect(e).toMatchObject({ code: 'invalid_args' })
    expect(e.message).toMatch(/Call list_saved_cards first/)
    expect(e.message).toMatch(/do not ask the user/i)
    expect(e.message).not.toMatch(/provide the itemId|please provide/i)
  })

  it('several cards listed: the id is required (the model is told to match the card the person named)', async () => {
    const { ctx, list } = makeCtx({ url: 'http://shop.localhost:3000/checkout' })
    list.mockResolvedValue([...items, { itemId: 'c'.repeat(32), revision: 1, kind: 'card', last4: '1111', brand: 'Mastercard', expired: false }])
    await listFirst(ctx)
    const e: any = await fillSavedCardTool.facts(ctx, cardArgs as never).catch((x) => x)
    expect(e).toMatchObject({ code: 'invalid_args' })
    expect(e.message).toMatch(/Several saved cards/)
  })

  it('fill_saved_login without an id uses the one login listed; the schema accepts the call', async () => {
    expect(fillSavedLoginTool.inputSchema.safeParse({ passwordRef: 'e2' }).success).toBe(true)
    expect(fillSavedCardTool.inputSchema.safeParse({ numberRef: 'e1' }).success).toBe(true)
    const { ctx } = makeCtx()
    await listFirst(ctx)
    resolve.mockImplementation(async (_c, _t, ref) => (ref === 'e1' ? field({ ref: 'e1', backendNodeId: 11, inputType: 'email' }) : field({ ref: 'e2', backendNodeId: 12, inputType: 'password', isCredentialField: true })))
    const facts: any = await fillSavedLoginTool.facts(ctx, { usernameRef: 'e1', passwordRef: 'e2' } as never)
    expect(facts.vault).toMatchObject({ itemId: LOGIN_ID, kind: 'login' })
  })
})

describe('VAULT1: after the fill, how it was verified, the wait for the OS check, and a check that was not answered', () => {
  const args = { itemId: LOGIN_ID, usernameRef: 'e1', passwordRef: 'e2' }
  const user = field({ ref: 'e1', backendNodeId: 11, inputType: 'email' })
  const pass = field({ ref: 'e2', backendNodeId: 12, inputType: 'password', isCredentialField: true })

  async function ready() {
    const made = makeCtx()
    const notice = vi.fn()
    ;(made.ctx as any).notice = notice
    await listFirst(made.ctx)
    resolve.mockImplementation(async (_c, _t, ref) => (ref === 'e1' ? user : pass))
    const facts = await fillSavedLoginTool.facts(made.ctx, args)
    return { ...made, notice, facts }
  }

  it('(B) a filled login tells the model that clicking the page\'s own sign-in button is ITS next step, and not to hand over or ask the person to sign in', async () => {
    const { ctx, facts } = await ready()
    const result: any = await fillSavedLoginTool.run(ctx, args, facts)
    expect(result.ok).toBe(true)
    expect(result.data.text).toBe(
      "The saved login is filled: the username and password are in the fields. The next step is YOURS: click the page's own sign-in button yourself, now, as a separate step. Do not call request_user_help and do not ask the user to sign in or to hand back for this. Hand over only if the page then asks for something the vault cannot supply (a code, a robot check).",
    )
    expect(fillSavedLoginTool.description).toContain("the login is filled and the next step is YOURS: click the page's own sign-in button yourself")
    expect(fillSavedLoginTool.description).toContain('Do not call request_user_help and do not ask the user to sign in or to hand back for this')
    expect(fillSavedLoginTool.description).toContain('hand over only if the page then asks for something the vault cannot supply (a code, a robot check)')
    expect(fillSavedLoginTool.description).toContain('only if the user asks')
  })

  it('(B) the username-only step keeps its own text (the sign-in click comes after the password page)', async () => {
    const { ctx } = await ready()
    const onlyUser = { itemId: LOGIN_ID, usernameRef: 'e1' }
    const facts = await fillSavedLoginTool.facts(ctx, onlyUser as never)
    const result: any = await fillSavedLoginTool.run(ctx, onlyUser as never, facts)
    expect(result.data.text).toMatch(/^Filled the username only\. Click Next/)
  })

  it('(A) the code the shell reports is carried in the result data; a shell that says nothing is "unknown", never a guess', async () => {
    for (const method of ['hello', 'two_step', 'bridge', 'test'] as const) {
      const { ctx, fill, facts } = await ready()
      fill.mockImplementation(async (_req: any, _signal: AbortSignal, notes?: any) => {
        notes?.verified?.(method)
        return { ok: true as const, delivery: 'done' as const, data: { filled: true as const } }
      })
      const result: any = await fillSavedLoginTool.run(ctx, args, facts)
      expect(result.data.method).toBe(method)
    }
    const { ctx, facts } = await ready()
    const quiet: any = await fillSavedLoginTool.run(ctx, args, facts) // the default fake host never calls notes
    expect(quiet.data.method).toBe('unknown')
  })

  it('(C) the wait is announced as an info notice with the fixed code of the check, start then end; a notice that throws never changes the fill', async () => {
    const { ctx, fill, notice, facts } = await ready()
    fill.mockImplementation(async (_req: any, _signal: AbortSignal, notes?: any) => {
      notes?.verifying?.(true, { verifier: 'windows' })
      notes?.verifying?.(false, { verifier: 'windows' })
      return { ok: true as const, delivery: 'done' as const, data: { filled: true as const } }
    })
    const result: any = await fillSavedLoginTool.run(ctx, args, facts)
    expect(result.ok).toBe(true)
    expect(notice.mock.calls).toEqual([
      ['notice.vault_verify', { state: 'start', verifier: 'windows' }, 'info'],
      ['notice.vault_verify', { state: 'end', verifier: 'windows' }, 'info'],
    ])
    expect(JSON.stringify(notice.mock.calls)).not.toMatch(/password|secret/i)
    notice.mockImplementation(() => {
      throw new Error('ledger down')
    })
    expect(((await fillSavedLoginTool.run(ctx, args, facts)) as any).ok).toBe(true)
  })

  it('(C) a check that was not answered in time: plain message, not retryable, and the model may try once more only if the person asks; nothing is filled', async () => {
    const { ctx, fill, facts } = await ready()
    fill.mockResolvedValueOnce({ ok: false, delivery: 'not_sent', code: 'timeout', message: 'Windows Hello was not answered in time. Nothing was filled.', retryable: false, diagnostic: 'os_verify:timeout:windows' } as any)
    const result: any = await fillSavedLoginTool.run(ctx, args, facts)
    expect(result).toMatchObject({ ok: false, code: 'timeout', delivery: 'not_sent', retryable: false, diagnostic: 'os_verify:timeout:windows' })
    expect(result.message).toBe('Windows Hello was not answered in time. Nothing was filled. Do not try again on your own: try once more only if the person asks you to.')
    expect(result.data).toBeUndefined()
  })

  it('(C) a cancelled check keeps its own message and code (denied_by_user); the "try once more" line belongs to a timeout only', async () => {
    const { ctx, fill, facts } = await ready()
    fill.mockResolvedValueOnce({ ok: false, delivery: 'not_sent', code: 'denied_by_user', message: 'You canceled Windows Hello. Nothing was filled.', retryable: false, diagnostic: 'os_verify:cancelled:windows' } as any)
    const result: any = await fillSavedLoginTool.run(ctx, args, facts)
    expect(result).toMatchObject({ ok: false, code: 'denied_by_user', delivery: 'not_sent' })
    expect(result.message).toBe('You canceled Windows Hello. Nothing was filled.')
  })

  it('(A)(C) the card tool gets the same notes and the same timeout line (an unanswered check on a card fill is just as plain)', async () => {
    const { ctx, fill } = makeCtx({ url: 'http://shop.localhost:3000/checkout' })
    ;(ctx as any).notice = notice_(ctx)
    await listFirst(ctx)
    const num = field({ ref: 'e5', backendNodeId: 21, autocomplete: 'cc-number', isPaymentField: true, frameUrl: 'http://pay.localhost:3000/card', frameId: 'PAY' })
    resolve.mockImplementation(async () => num)
    const cardArgs = { itemId: CARD_ID, numberRef: 'e5' }
    const facts: any = await fillSavedCardTool.facts(ctx, cardArgs)
    fill.mockImplementationOnce(async (_req: any, _signal: AbortSignal, notes?: any) => {
      notes?.verifying?.(true, { verifier: 'windows' })
      notes?.verified?.('hello')
      notes?.verifying?.(false, { verifier: 'windows' })
      return { ok: true as const, delivery: 'done' as const, data: { filled: true as const } }
    })
    const done: any = await fillSavedCardTool.run(ctx, cardArgs, facts)
    expect(done.data.method).toBe('hello')
    expect(noticeCalls(ctx).map((c) => c[1].state)).toEqual(['start', 'end'])
    fill.mockResolvedValueOnce({ ok: false, delivery: 'not_sent', code: 'timeout', message: 'Windows Hello was not answered in time. Nothing was filled.', retryable: false, diagnostic: 'os_verify:timeout:windows' } as any)
    const late: any = await fillSavedCardTool.run(ctx, cardArgs, facts)
    expect(late).toMatchObject({ ok: false, code: 'timeout', retryable: false })
    expect(late.message).toMatch(/Nothing was filled\. Do not try again on your own: try once more only if the person asks you to\.$/)
  })
})

function notice_(ctx: ToolContext) {
  const calls: any[][] = []
  ;(ctx as any).__notices = calls
  return (...a: any[]) => {
    calls.push(a)
  }
}
function noticeCalls(ctx: ToolContext): any[][] {
  return (ctx as any).__notices
}
