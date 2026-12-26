// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// C2 (agent UI pass): a long account label on a sign-in question is cut where it can be, marked as cut, and never leaves a dangling "(" in the title or the Account row.
import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ApprovalRequest } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { resetRunsForTests } from '../state/runs'
import { ApprovalCard, cutLabel } from './ApprovalCard'

const LABEL = 'riley.quinn.with.a.very.long.address.for.testing@some-company-mail.example.com (1Password)'
const req = (): ApprovalRequest => ({ id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: { profileId: 'p1', label: 'A', name: 'Personal', home: true }, actionClass: 'credential_fill', tpl: 'approval.credential_fill', values: { kind: 'vault_fill', label: LABEL, site: 'https://login-fx.test' }, origin: 'https://login-fx.test', ruleIds: [], whyTpl: 'why.default.credential_fill', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false } as ApprovalRequest)
beforeEach(() => { setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined }); resetRunsForTests(); setRegistryForTests(buildRegistry({})) })
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('C2: cutLabel', () => {
  it('keeps a short label, cuts a long one before an opened bracket and marks the cut', () => {
    expect(cutLabel('a@b.test (1Password)', 80)).toBe('a@b.test (1Password)')
    const cut = cutLabel(LABEL, 80)
    expect(cut.endsWith('…')).toBe(true)
    expect(cut).not.toContain('(')
    expect(cutLabel('x'.repeat(100), 80)).toBe('x'.repeat(80) + '…')
  })
})
describe('C2: the sign-in question', () => {
  it('has no dangling bracket in the title or the Account row', () => {
    render(<ApprovalCard approval={req()} />)
    const title = document.querySelector('.ap-approval__headline')!.textContent!
    const rows = document.querySelector('[data-testid="vault-rows"]')!.textContent!
    for (const t of [title, rows]) expect((t.match(/\(/g) ?? []).length).toBe((t.match(/\)/g) ?? []).length)
  })
})
