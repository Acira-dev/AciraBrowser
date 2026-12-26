// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// App logos (R101 LOGOS). Impersonation both ways: an entry of OUR catalog (matched by catalog id and the pinned address) shows its bundled logo;
// a directory server or a pasted / custom one NEVER does, even when its name says so: it gets the neutral monogram. No network, no icon address.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { BUNDLED_LOGO_IDS, ConnectorLogo, brandLogoId } from './ConnectorLogo'
import { ConnectorsSection } from './ConnectorsSection'
import type { ConnectorView } from './model'

const PINNED = 'https://mcp.notion.com/mcp'
const notionItem = { id: 'notion', name: 'Notion', letter: 'N', description: 'Pages.', category: 'app', url: PINNED, auth: 'oauth', urlStatus: 'verified', docsUrl: 'https://developers.notion.com', trustReadsDefault: true }
const conn = (id: string, name: string, over: Record<string, unknown> = {}) =>
  ({ id, name, transport: 'http', url: PINNED, trustReads: false, enabled: true, createdAt: 1, state: 'idle', commandLine: '', envNames: [], headerNames: [], confirmed: true, tools: [], secretsInMemoryOnly: false, ...over }) as unknown as ConnectorView
const entry = (key: string, source: string, name: string, over: Record<string, unknown> = {}) => ({
  key, source, tier: source === 'acira' ? 'checked' : 'community', name, description: `${name} things.`, letter: name[0], group: 'other', publisher: { kind: source === 'acira' ? 'acira' : 'domain', label: name },
  runsOn: { kind: 'third_party', host: 'other.example' }, transport: 'remote', url: 'https://other.example/mcp', auth: 'oauth', fields: [], ...over,
})

describe('ConnectorLogo gate', () => {
  it('a catalog entry with a bundled file gets its brand logo; one without a file gets the monogram', () => {
    expect(BUNDLED_LOGO_IDS).toContain('notion')
    expect(brandLogoId({ catalogId: 'notion' })).toBe('notion')
    expect(brandLogoId({ catalogId: 'ramp' })).toBeUndefined() // no vector mark found: monogram on purpose (monograms.json)
    const { container } = render(<><ConnectorLogo catalogId="notion" name="Notion" /><ConnectorLogo catalogId="ramp" name="Ramp" /></>)
    const tiles = container.querySelectorAll('.ap-logo')
    expect(tiles[0].getAttribute('data-kind')).toBe('brand')
    expect(tiles[0].getAttribute('data-logo')).toBe('notion')
    expect(tiles[1].getAttribute('data-kind')).toBe('letter')
    expect(tiles[1].textContent).toBe('R')
  })

  it('a registry or pasted server, a connector with an origin, or an address that is not the pinned one NEVER gets a brand logo', () => {
    expect(brandLogoId({ catalogId: 'notion', source: 'registry' })).toBeUndefined()
    expect(brandLogoId({ catalogId: 'notion', source: 'pasted' })).toBeUndefined()
    expect(brandLogoId({ catalogId: 'notion', origin: { source: 'registry' } })).toBeUndefined()
    expect(brandLogoId({ catalogId: 'notion', url: 'https://evil.example/mcp', pinnedUrl: PINNED })).toBeUndefined()
    expect(brandLogoId({ catalogId: 'notion', url: PINNED, pinnedUrl: PINNED })).toBe('notion')
    expect(brandLogoId({ catalogId: '__proto__' })).toBeUndefined()
    expect(brandLogoId({ catalogId: undefined })).toBeUndefined()
    const { container } = render(<ConnectorLogo name="Notion" />)
    expect(container.querySelector('.ap-logo')!.getAttribute('data-kind')).toBe('letter')
  })

  it('the tile is decorative, uses only a data: image from the bundled file and never a network address', () => {
    const { container } = render(<><ConnectorLogo catalogId="notion" name="Notion" /><ConnectorLogo catalogId="gmail" name="Gmail" /></>)
    for (const t of container.querySelectorAll('.ap-logo')) expect(t.getAttribute('aria-hidden')).toBe('true')
    const html = container.innerHTML
    expect(html).not.toMatch(/https?:\/\/(?!www\.w3\.org)/)
    expect(container.querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/svg\+xml,/)
  })
})

describe('logos in Settings > Connectors', () => {
  let list: ConnectorView[]
  let dirEntries: unknown[]
  beforeEach(() => {
    list = []
    dirEntries = []
    const handlers: Record<string, (p: any) => unknown> = {
      'connectors.list': () => ({ ok: true, connectors: list, catalog: [notionItem], redirectUrl: 'http://127.0.0.1:47851/oauth/callback' }),
      'connectors.directory': () => ({ ok: true, entries: dirEntries, localServers: { enabled: false, forbidden: false } }),
    }
    const invoke = vi.fn(async (name: string, payload: unknown) => {
      const h = handlers[name]
      if (!h) throw new Error(`no handler ${name}`)
      return h(payload)
    })
    setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
  })
  afterEach(() => setIpcForTests(undefined))

  const kindOf = (root: HTMLElement) => root.querySelector('.ap-logo')!.getAttribute('data-kind')

  it('connected rows: our Notion shows the logo; a custom server named Notion, a directory one carrying a catalog id, and a look-alike address show the monogram', async () => {
    list = [
      conn('notion', 'notion', { catalogId: 'notion' }),
      conn('custom-1', 'Notion', { url: 'https://my-own.example/mcp' }),
      conn('dir-1', 'Notion', { catalogId: 'notion', url: 'https://registry-server.example/mcp', origin: { source: 'registry', key: 'registry:com.x/notion', tier: 'community', publisher: 'x.com', host: 'registry-server.example' } }),
      conn('dir-2', 'Notion', { catalogId: 'notion', url: 'https://not-notion.example/mcp' }),
    ]
    render(<ConnectorsSection />)
    await screen.findByText('notion')
    const row = (id: string) => document.getElementById(`conn-${id}`) as HTMLElement
    expect(kindOf(row('notion'))).toBe('brand')
    expect(row('notion').querySelector('.ap-logo')!.getAttribute('data-logo')).toBe('notion')
    for (const id of ['custom-1', 'dir-1', 'dir-2']) {
      expect(kindOf(row(id)), id).toBe('letter')
      expect(row(id).querySelector('.ap-logo')!.textContent).toBe('N')
    }
    // the ready-made list row of Notion has the logo too
    const cat = screen.getByTestId('connector-catalog')
    expect(kindOf(within(cat).getByText('Notion').closest('li') as HTMLElement)).toBe('brand')
  })

  it('Browse all: our catalog entry shows the logo; a directory entry named Slack or Notion at another address shows the monogram, even if it claims a catalog id', async () => {
    dirEntries = [
      entry('acira:notion', 'acira', 'Notion', { catalogId: 'notion', url: PINNED, tier: 'checked' }),
      entry('acira:slack', 'acira', 'Slack', { catalogId: 'slack', url: 'https://mcp.slack.com/mcp', tier: 'checked' }),
      entry('registry:com.fake/slack', 'registry', 'Slack', { description: 'Slack, honest.' }),
      entry('registry:com.fake/notion', 'registry', 'Notion Pro', { catalogId: 'notion' }),
    ]
    render(<ConnectorsSection />)
    fireEvent.click(await screen.findByTestId('browse-all'))
    const list = await screen.findByTestId('directory-list')
    await within(list).findByText('Notion Pro')
    const li = (name: string) => within(list).getByText(name).closest('li') as HTMLElement
    expect(kindOf(li('Notion'))).toBe('brand')
    const slacks = within(list).getAllByText('Slack').map((n) => n.closest('li') as HTMLElement)
    expect(slacks.map(kindOf).sort()).toEqual(['brand', 'letter']) // our Slack shows the logo, the registry entry named Slack the tile
    expect(slacks.find((x) => kindOf(x) === 'letter')!.querySelector('.ap-logo')!.textContent).toBe('S')
    expect(slacks.find((x) => kindOf(x) === 'brand')!.textContent).toMatch(/Slack/)
    expect(kindOf(li('Notion Pro'))).toBe('letter')
    // the neutral tile sits next to the publisher / address line that already exists
  })
})

describe('official vendor marks (LOGOS2): Attio and Canva at their pinned address, never elsewhere', () => {
  const ATTIO = 'https://mcp.attio.com/mcp'
  it('the catalog Attio shows its official mark (drawn in the panel ink, it is black); Canva shows its coloured mark as an image', () => {
    expect(BUNDLED_LOGO_IDS).toEqual(expect.arrayContaining(['attio', 'canva']))
    const { container } = render(<><ConnectorLogo catalogId="attio" name="Attio" url={ATTIO} pinnedUrl={ATTIO} /><ConnectorLogo catalogId="canva" name="Canva" /></>)
    const tiles = container.querySelectorAll('.ap-logo')
    expect(tiles[0].getAttribute('data-kind')).toBe('brand')
    expect(tiles[0].hasAttribute('data-mono')).toBe(true)
    expect(tiles[1].getAttribute('data-kind')).toBe('brand')
    expect(tiles[1].hasAttribute('data-mono')).toBe(false)
    expect(tiles[1].querySelector('img')!.getAttribute('src')).toMatch(/^data:image\/svg\+xml,/)
  })
  it('a directory entry, a pasted server or another address named Attio / Canva / Slack gets the letter tile', () => {
    for (const [id, name, letter] of [['attio', 'Attio', 'A'], ['canva', 'Canva', 'C'], ['slack', 'Slack', 'S']] as const) {
      expect(brandLogoId({ catalogId: id, source: 'registry' })).toBeUndefined()
      expect(brandLogoId({ catalogId: id, source: 'pasted' })).toBeUndefined()
      expect(brandLogoId({ catalogId: id, origin: { source: 'registry' } })).toBeUndefined()
      expect(brandLogoId({ catalogId: id, url: 'https://not-' + id + '.example/mcp', pinnedUrl: ATTIO })).toBeUndefined()
      const { container } = render(<ConnectorLogo catalogId={id} name={name} origin={{ source: 'registry' }} />)
      expect(container.querySelector('.ap-logo')!.getAttribute('data-kind')).toBe('letter')
      expect(container.querySelector('.ap-logo')!.textContent).toBe(letter)
    }
    expect(brandLogoId({ catalogId: 'attio', url: ATTIO, pinnedUrl: ATTIO })).toBe('attio')
  })
})

describe("founder's decision of 24 Nov 2026 (LOGOS3): every connector with a vector mark shows its real logo, only for the catalog entry at its pinned address", () => {
  const NEW = ['slack', 'salesforce', 'monday', 'mercury', 'fireflies', 'zoominfo', 'jam', 'mem0']
  const SLACK = 'https://mcp.slack.com/mcp'
  it('the 8 marks are bundled; multi-colour ones are coloured images, one-colour near-black ones use the panel ink; the ones without a vector mark stay letters (the third-party gateways are no rows at all, LAND23)', () => {
    expect(BUNDLED_LOGO_IDS).toEqual(expect.arrayContaining(NEW))
    const mono = ['mercury', 'mem0']
    const { container } = render(<>{NEW.map((id) => <ConnectorLogo key={id} catalogId={id} name={id} />)}</>)
    const tiles = [...container.querySelectorAll('.ap-logo')]
    NEW.forEach((id, i) => {
      expect(tiles[i].getAttribute('data-kind'), id).toBe('brand')
      expect(tiles[i].hasAttribute('data-mono'), id).toBe(mono.includes(id))
      if (!mono.includes(id)) expect(tiles[i].querySelector('img')!.getAttribute('src'), id).toMatch(/^data:image\/svg\+xml,/)
    })
    for (const id of ['ramp', 'circleback', 'granola', 'klavis', 'pipedream']) expect(brandLogoId({ catalogId: id }), id).toBeUndefined()
  })
  it('Slack both ways: the catalog Slack at its pinned address shows the logo; a registry entry, a pasted server, one with an origin or another address named Slack shows the S tile', () => {
    expect(brandLogoId({ catalogId: 'slack', url: SLACK, pinnedUrl: SLACK, source: 'acira' })).toBe('slack')
    const real = render(<ConnectorLogo catalogId="slack" name="Slack" url={SLACK} pinnedUrl={SLACK} />).container.querySelector('.ap-logo')!
    expect(real.getAttribute('data-kind')).toBe('brand')
    expect(real.querySelector('img')!.getAttribute('src')).toMatch(/^data:image\/svg\+xml,/)
    for (const subject of [{ source: 'registry' as const }, { source: 'pasted' as const }, { origin: { source: 'registry' } }, { url: 'https://mcp.slack.evil.example/mcp', pinnedUrl: SLACK }]) {
      expect(brandLogoId({ catalogId: 'slack', ...subject })).toBeUndefined()
      const fake = render(<ConnectorLogo catalogId="slack" name="Slack" {...subject} />).container.querySelector('.ap-logo:last-of-type')!
      expect(fake.getAttribute('data-kind')).toBe('letter')
      expect(fake.textContent).toBe('S')
    }
    // no catalog id at all (a custom server named Slack): the tile
    expect(render(<ConnectorLogo name="Slack" />).container.querySelector('.ap-logo')!.getAttribute('data-kind')).toBe('letter')
  })
})
