// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// LAND23 (d): the logo rule in the head's connector surfaces. The plan-card row of a connected app and the approval question of a connector action draw the brand logo ONLY for a
// Checked-by-Acira connection (catalog id, pinned address, no directory origin; the engine sets `catalogId` / `connectorCatalogId` only then). Anything else: the letter tile.
import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, CardApp, ProfileRef } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { resetRunsForTests } from '../state/runs'
import { CardAppRow } from '../permissions/CardAppRow'
import { ApprovalCard } from './ApprovalCard'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const req = (values: ApprovalRequest['values']): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'connector_write', tpl: 'approval.connector',
  values, origin: 'mcp:notion', frameSeq: 0, ruleIds: ['default.ask_first.connector_write'], whyTpl: 'why', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false, ...({} as object),
} as ApprovalRequest)
const app = (over: Partial<CardApp> = {}): CardApp => ({ id: 'app:notion', app: 'notion', name: 'Notion', noun: 'pages', families: ['read'], floors: [], verified: true, decision: 'allow', ...over })

beforeEach(() => {
  setIpcForTests({ available: true, invoke: vi.fn(async () => ({ ok: true })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  resetRunsForTests()
  setRegistryForTests(buildRegistry({}))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('LAND23 (d): the plan-card app row', () => {
  it('a Checked-by-Acira app (catalog id) shows its brand logo; the same words from a directory server show the letter tile', () => {
    const a = render(<ul><CardAppRow app={app({ catalogId: 'notion' })} editable onChange={() => undefined} /></ul>)
    expect(a.container.querySelector('.ap-logo')?.getAttribute('data-kind')).toBe('brand')
    expect(a.container.querySelector('.ap-logo')?.getAttribute('data-logo')).toBe('notion')
    a.unmount()
    // a server that names itself "Notion" but came from the directory: not verified, no catalog id -> the letter tile
    const b = render(<ul><CardAppRow app={app({ verified: false, decision: 'ask' })} editable onChange={() => undefined} /></ul>)
    expect(b.container.querySelector('.ap-logo')?.getAttribute('data-kind')).toBe('letter')
    b.unmount()
    // even a (wrongly) present catalog id is not drawn when the app is not verified
    const c = render(<ul><CardAppRow app={app({ verified: false, catalogId: 'notion', decision: 'ask' })} editable onChange={() => undefined} /></ul>)
    expect(c.container.querySelector('.ap-logo')?.getAttribute('data-kind')).toBe('letter')
  })
})

describe('LAND23 (d): the approval "Affects" row of a connector action', () => {
  const values = { connector: 'notion.create_pages', connectorName: 'notion', toolTitle: 'Delete pages', items: '“Plan” (0b1c2d3e…0010)', itemCount: 1 }
  it('the logo beside the Affects row only with the engine\'s catalog id; otherwise a letter', () => {
    const a = render(<ApprovalCard approval={req({ ...values, connectorCatalogId: 'notion' })} />)
    const logo = a.container.querySelector('[data-testid="approval-logo"] .ap-logo')
    expect(logo?.getAttribute('data-kind')).toBe('brand')
    expect(a.container.textContent).toContain('Affects')
    a.unmount()
    const b = render(<ApprovalCard approval={req(values)} />)
    expect(b.container.querySelector('[data-testid="approval-logo"] .ap-logo')?.getAttribute('data-kind')).toBe('letter')
  })
})
