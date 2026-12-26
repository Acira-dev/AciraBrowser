// Test doubles for the browser tools: a scriptable CdpTransport and an in-memory BrowserHost.
import type {
  BrowserHost,
  CdpTransport,
  TabClaimMode,
  TabInfo,
  ToolContext,
} from '../../src/contracts'

export type Responder = (
  method: string,
  params: Record<string, unknown> | undefined,
  sessionId: string | undefined,
) => unknown

export class FakeTransport implements CdpTransport {
  calls: Array<{ method: string; params?: Record<string, unknown>; sessionId?: string }> = []
  released = false
  epochN = 1
  private handlers = new Map<string, Set<(params: any, sessionId: string) => void>>()

  constructor(public responder: Responder = () => ({})) {}

  async send<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<T> {
    this.calls.push({ method, params, sessionId })
    const out = this.responder(method, params, sessionId)
    if (out instanceof Error) throw out
    return out as T
  }

  on(event: string, handler: (params: any, sessionId: string) => void): () => void {
    let set = this.handlers.get(event)
    if (!set) this.handlers.set(event, (set = new Set()))
    set.add(handler)
    return () => set.delete(handler)
  }

  emit(event: string, params: unknown, sessionId = ''): void {
    for (const h of this.handlers.get(event) ?? []) h(params, sessionId)
  }

  listenerCount(event: string): number {
    return this.handlers.get(event)?.size ?? 0
  }

  epoch(): number {
    return this.epochN
  }

  release(): void {
    this.released = true
  }

  methods(): string[] {
    return this.calls.map((c) => c.method)
  }
}

export interface FakeTab extends TabInfo {
  transport?: FakeTransport
}

/** Default CDP answers sufficient for attach + a tiny page with one button. */
export function pageResponder(overrides: Responder = () => undefined): Responder {
  return (method, params, sessionId) => {
    const o = overrides(method, params, sessionId)
    if (o !== undefined) return o
    switch (method) {
      case 'Runtime.evaluate':
        // tabs(open) polls location.href + readyState until the new page is loaded.
        if (String(params?.expression ?? '').includes('location.href')) {
          return { result: { value: 'https://example.com/ complete' } }
        }
        return { result: { value: 'visible' } }
      case 'Page.getFrameTree':
        return {
          frameTree: {
            frame: { id: 'main', loaderId: 'L1', url: 'https://example.com/' },
          },
        }
      case 'Accessibility.getPartialAXTree': {
        // The live identity of the two nodes of the default page below.
        const id = (params as { backendNodeId?: number } | undefined)?.backendNodeId
        if (id === 11) return { nodes: [{ role: { type: 'role', value: 'button' }, name: { type: 'string', value: 'Buy now' } }] }
        if (id === 10) return { nodes: [{ role: { type: 'role', value: 'heading' }, name: { type: 'string', value: 'Shop' } }] }
        return { nodes: [] }
      }
      case 'Accessibility.getFullAXTree':
        return {
          nodes: [
            { nodeId: '1', role: { type: 'role', value: 'RootWebArea' }, childIds: ['2', '3'] },
            { nodeId: '2', role: { type: 'role', value: 'heading' }, name: { type: 'string', value: 'Shop' }, backendDOMNodeId: 10 },
            { nodeId: '3', role: { type: 'role', value: 'button' }, name: { type: 'string', value: 'Buy now' }, backendDOMNodeId: 11 },
          ],
        }
      default:
        return {}
    }
  }
}

export interface FakeHostOptions {
  tabs?: FakeTab[]
  acquire?: (tabId: string) => FakeTransport | null
  captured?: Uint8Array
}

export function makeHost(opts: FakeHostOptions = {}) {
  const tabs = new Map<string, FakeTab>((opts.tabs ?? []).map((t) => [t.tabId, t]))
  const transports = new Map<string, FakeTransport>()
  const closed = new Set<(id: string) => void>()
  const calls: Array<{ fn: string; args: unknown[] }> = []
  let nextTab = 100

  const host = {
    calls,
    tabs,
    transports,
    async listProfiles() {
      return [
        { profileId: 'p-home', name: 'Home', isDefault: true, restricted: false },
        { profileId: 'p-tor', name: 'Tor', isDefault: false, restricted: true },
      ]
    },
    async activeProfileId() {
      return 'p-home'
    },
    async listTabs() {
      return [...tabs.values()]
    },
    async getTab(id: string) {
      return tabs.get(id)
    },
    async activeTab() {
      return [...tabs.values()].find((t) => t.visible)
    },
    async openTab(o: { url: string; profileId: string; background: boolean; afterTabId?: string }) {
      calls.push({ fn: 'openTab', args: [o] })
      const tab: FakeTab = {
        tabId: `t${nextTab++}`,
        profileId: o.profileId,
        url: o.url,
        title: '',
        visible: !o.background,
      }
      tabs.set(tab.tabId, tab)
      return tab
    },
    async closeTab(id: string) {
      calls.push({ fn: 'closeTab', args: [id] })
      tabs.delete(id)
    },
    async activateTab(id: string) {
      calls.push({ fn: 'activateTab', args: [id] })
    },
    async acquireCdp(id: string) {
      calls.push({ fn: 'acquireCdp', args: [id] })
      const t = opts.acquire ? opts.acquire(id) : new FakeTransport(pageResponder())
      if (t) transports.set(id, t)
      return t
    },
    async captureTab(id: string, o?: { quality?: number; mask?: boolean }) {
      calls.push({ fn: 'captureTab', args: [id, o] })
      return opts.captured ?? new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
    },
    async prepareAgentTab() {},
    async releaseAgentTab() {},
    async groupTabs() {},
    async setWorkingIndicator() {},
    async notify() {},
    async openFileDialog() {
      return []
    },
    onUserInput: () => () => {},
    onTabClosed(h: (id: string) => void) {
      closed.add(h)
      return () => closed.delete(h)
    },
    onPageNavigation: () => () => {},
    observePrivateNetwork: () => () => {},
    vault: { list: async () => [], fill: async () => ({ ok: false as const, delivery: 'not_sent' as const, code: 'internal' as const, message: '', retryable: false }) },
    imports: { sources: async () => [], runBrowserImport: async () => ({ imported: 0, skipped: 0 }), passwordsCsv: async () => ({ imported: 0, skipped: 0 }) },
    fireTabClosed(id: string) {
      for (const h of closed) h(id)
    },
  }
  return host as unknown as BrowserHost & typeof host
}

export function tab(
  tabId: string,
  extra: Partial<TabInfo> = {},
): FakeTab {
  return {
    tabId,
    profileId: 'p-home',
    url: 'https://example.com/',
    title: 'Example',
    visible: false,
    ...extra,
  }
}

export function makeCtx(
  host: BrowserHost,
  usable: string[],
  extra: { signal?: AbortSignal; claims?: Map<string, TabClaimMode>; contextWindow?: number } = {},
): ToolContext & { claims: Map<string, TabClaimMode> } {
  const claims = extra.claims ?? new Map<string, TabClaimMode>()
  return {
    host,
    runId: 'run1',
    workerId: 'w1',
    signal: extra.signal ?? new AbortController().signal,
    ...(extra.contextWindow !== undefined ? { contextWindow: extra.contextWindow } : {}),
    canUseTab: (id: string) => usable.includes(id) || claims.has(id),
    claimTab: (id: string, mode: TabClaimMode) => {
      claims.set(id, mode)
    },
    claims,
  }
}
