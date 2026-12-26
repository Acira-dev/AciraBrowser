// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// LAND23 (c) + (g): Settings > Connectors shows what the organisation's managed policy does to connectors, locked (like the vault rows); Settings > Integrations offers no third-party
// gateway ("Connect many apps at once") any more.
import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { IntegrationsSection } from '../integrations/IntegrationsSection'
import { ConnectorsSection } from './ConnectorsSection'

let managed: unknown
beforeEach(() => {
  managed = undefined
  const handlers: Record<string, (p: unknown) => unknown> = {
    'connectors.list': () => ({ ok: true, connectors: [], catalog: [], ...(managed ? { managed } : {}) }),
    'integrations.list': () => ({ ok: true, platforms: [], accounts: [], channels: [], cloud: { configured: false, signedIn: false } }),
  }
  setIpcForTests({ available: true, invoke: vi.fn(async (n: string, p: unknown) => handlers[n]?.(p)) as unknown as IpcClient['invoke'] })
})
afterEach(() => setIpcForTests(undefined))

describe('LAND23 (c): managed state in Settings > Connectors', () => {
  it('nothing managed: no locked note', async () => {
    render(<ConnectorsSection />)
    await screen.findByTestId('connectors-section')
    await waitFor(() => expect(screen.queryByTestId('connectors-managed')).toBeNull())
  })
  it('the directory off, an allow-list and no local programs: one locked note that says each', async () => {
    managed = { directory: false, restricted: true, localServers: false }
    render(<ConnectorsSection />)
    const note = await screen.findByTestId('connectors-managed')
    expect(note.hasAttribute('data-locked')).toBe(true)
    expect(note.querySelectorAll('p').length).toBe(4) // set by your organisation + the three effects
  })
})

describe('LAND23 (g): no third-party gateway in Settings > Integrations', () => {
  it('without platforms the "Connect many apps at once" group is not drawn', async () => {
    render(<IntegrationsSection />)
    await screen.findByTestId('integrations-section')
    expect(screen.queryByText(/Connect many apps at once/i)).toBeNull()
    expect(document.body.textContent ?? '').not.toMatch(/Klavis|Zapier|Composio|Pipedream/i)
  })
})
