// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-B2: the person's per-site answers about where page content goes are rows of the Rules sheet and of Settings > Rules, each with its sentence and one Remove. Synthetic events are
// answered "yes" by test-setup (ui/trustedInput.test.tsx proves a synthetic event does nothing without that).
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { SiteContentRows } from './SiteContent'

let rows: Array<{ site: string; decision: string; at: number }>
let invoke: ReturnType<typeof vi.fn>

beforeEach(() => {
  rows = [{ site: 'chase.com', decision: 'allow_cloud', at: 1 }, { site: 'wiki.example', decision: 'local_only', at: 2 }]
  invoke = vi.fn(async (name: string, payload?: unknown) => {
    if (name === 'siteContent.list') return { rows }
    if (name === 'siteContent.revoke') {
      rows = rows.filter((r) => r.site !== (payload as { site: string }).site)
      return { ok: true }
    }
    return { ok: true }
  })
  setIpcForTests({ invoke: invoke as never })
})
afterEach(() => setIpcForTests(undefined))

describe('SiteContentRows', () => {
  it('one row per answer, in the person\'s words: a cloud model may read the site (and what it read cannot be taken back) / the site stays on this computer', async () => {
    render(<SiteContentRows />)
    const list = await screen.findByTestId('site-content-rows')
    const items = within(list).getAllByTestId('site-content-row')
    expect(items).toHaveLength(2)
    expect(items[0]!.textContent).toContain('A model in the cloud may read pages from chase.com. Pages it already read cannot be taken back.')
    expect(items[1]!.textContent).toContain('Pages from wiki.example stay on this computer.')
    expect(screen.getByText('Where page content goes')).toBeInTheDocument()
  })

  it('Remove sends the revoke for that site, the row goes, and the person is told it reaches the running task too', async () => {
    render(<SiteContentRows />)
    fireEvent.click(await screen.findByRole('button', { name: 'Remove the rule for chase.com' }))
    await waitFor(() => expect(screen.queryByText(/chase\.com/)).toBeNull())
    expect(invoke).toHaveBeenCalledWith('siteContent.revoke', { site: 'chase.com' })
    expect(screen.getByTestId('site-content-note').textContent).toBe('Removed. This applies to the task that is running too.')
    expect(screen.getAllByTestId('site-content-row')).toHaveLength(1)
  })

  it('a refusal by the core says so in plain words and keeps the row', async () => {
    invoke.mockImplementation(async (name: string) => {
      if (name === 'siteContent.list') return { rows }
      throw new Error('forbidden')
    })
    render(<SiteContentRows />)
    fireEvent.click(await screen.findByRole('button', { name: 'Remove the rule for wiki.example' }))
    await waitFor(() => expect(screen.getByTestId('site-content-note').textContent).toBe('Could not remove it. Try again.'))
    expect(screen.getAllByTestId('site-content-row')).toHaveLength(2)
  })

  it('draws nothing when the person has given no answer, or when the core cannot say', async () => {
    rows = []
    const { container, unmount } = render(<SiteContentRows />)
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('siteContent.list', {}))
    expect(container.textContent).toBe('')
    unmount()
    invoke.mockImplementation(async () => { throw new Error('down') })
    const again = render(<SiteContentRows />)
    await waitFor(() => expect(invoke).toHaveBeenCalled())
    expect(again.container.textContent).toBe('')
  })
})
