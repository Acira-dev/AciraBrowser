// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-2 (spec 105 section 2.3): the ONE "Connect your AI" component. Three hosts mount this same markup and CSS: the first-run setup card (2 columns),
// the side panel (1 column, fills its thread) and Settings > Acira > Model > Add an AI (2 columns). It is a stack of views; each replaces the previous one in
// place (220 ms slide, the host's height animates between them), and a back arrow returns. All data and every connect call go through the injected `ConnectApi`.
import { setConnectSay, setConnectText } from './strings'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BrandIcon } from '../../components/BrandLogo'
import { Ctx, foundItems, type ConnectCtx } from './ctx'
import type { ConnectAIProps, ConnectHandle, ConnectOutcome, ConnectView, FoundReport, ProviderEntry } from './types'
import { endedQuietly } from './plans'
import { WayView, WaysView, EntryView } from './views'
import './connect-ai.css'

const TWO_COLUMNS_AT = 420
/** From this width a form keeps a readable column (440) instead of stretching its field and button across the whole host (Settings). */
const WIDE_AT = 520
const LEAVE_MS = 160

interface Leaving { id: number; html: string; kind: string; dir: 'fwd' | 'back' }

/**
 * W-SIGNIN: the one sign-in a place of this window was showing when the opened tab took the front, with the steps that led to it. Only that place (Settings / the setup card, or the side panel: they
 * differ by their layout) comes back to it. Every other place shows its normal list, where the plan's own row says that it waits (views.tsx, PlansView).
 */
let kept: { place: string; stack: ConnectView[] } | undefined
/** The person went to another page of Settings: they left the sign-in themselves. When the opened tab takes the front, the app has already named another surface before this one goes. */
const leftByThePerson = (): boolean => document.documentElement.dataset.surface === 'settings'
/** A key outside this component (an expired AI's "Sign in" in the list above it) started plan `id`'s sign-in for this place: call it before the place is drawn anew, and it shows that sign-in waiting. */
export function signInStartedAt(place: 'auto' | 'fill', id: string): void { kept = { place, stack: [{ kind: 'way', way: 'plan' }, { kind: 'signin', id, resume: true }] } }
const signinOf = (stack: ConnectView[] | undefined) => { const v = stack?.[stack.length - 1]; return v?.kind === 'signin' ? v : undefined }

const viewKey = (v: ConnectView): string => v.kind === 'way' ? `way:${v.way}` : v.kind === 'provider' ? `provider:${v.entry.id}` : v.kind === 'signin' ? `signin:${v.id}` : v.kind

export const ConnectAI = forwardRef<ConnectHandle, ConnectAIProps>(function ConnectAI(
  { api, start = 'ways', columns = 'auto', layout = 'auto', onConnected, onDone, onViewChange, brand, className, t, say },
  ref,
) {
  setConnectText(t) // before any view renders or any entry is built: every word of this component follows the host's language
  setConnectSay(say) // and the sentences the agent core wrote (the coding agents' isolation lines)
  const root: ConnectView = useMemo(() => (start === 'entry' ? { kind: 'entry' } : { kind: 'ways' }), [start])
  const [stack, setStack] = useState<ConnectView[]>([root])
  const [dir, setDir] = useState<'fwd' | 'back' | null>(null)
  const [leaving, setLeaving] = useState<Leaving | null>(null)
  const [cols, setCols] = useState<1 | 2>(columns === 2 ? 2 : 1)
  const [wide, setWide] = useState(false)
  const [height, setHeight] = useState<number | undefined>()
  const [providers, setProviders] = useState<ProviderEntry[] | undefined>()
  const [report, setReport] = useState<FoundReport | undefined>()
  const [scanning, setScanning] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const activeRef = useRef<HTMLDivElement>(null)
  const seq = useRef(0)
  const stackRef = useRef(stack)
  stackRef.current = stack
  const top = stack[stack.length - 1]!

  // ---- data: the provider list once, the scan once (and again when connections change elsewhere or the person asks) ----
  // 14.10 (architecture review): each scan has its ticket; only the newest one's answer is shown and only it ends "scanning" (an older, slower scan could win before), and
  // nothing is set once the view is gone
  const scanTicket = useRef(0), mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const rescan = useCallback(async (refresh = true) => {
    if (!api.detect) return
    const ticket = ++scanTicket.current
    const mine = () => mounted.current && ticket === scanTicket.current
    setScanning(true)
    try { const found = await api.detect(refresh); if (mine()) setReport(found) } catch { if (mine()) setReport(undefined) } finally { if (mine()) setScanning(false) }
  }, [api])
  useEffect(() => {
    let live = true
    void api.providers().then(p => { if (live) setProviders(p) }).catch(() => { if (live) setProviders([]) })
    void rescan(false)
    return () => { live = false }
  }, [api, rescan])
  useEffect(() => api.onChange?.(() => { void rescan(true) }), [api, rescan])
  // W-SIGNIN: a sign-in this place started, and that still waits (its page is open in a tab, and the host swapped this surface away while the person was there), is shown again as the same waiting view
  // on top of the steps that led to it, never as a fresh start. One that was started anywhere else never takes this place over.
  const place = layout
  const [back] = useState(() => (kept?.place === place ? kept.stack : undefined))
  const cameBack = useRef(false)
  useEffect(() => {
    let live = true
    const waiting = signinOf(back)
    if (back && waiting) void api.plans().then(list => {
      if (!live || signinOf(stackRef.current)) return
      const p = list.find(x => x.id === waiting.id)
      if (!p || p.status === 'connected' || endedQuietly(p)) { kept = undefined; return } // it is over; only a real refusal still says why, here, where it was started
      const from = back.findIndex(v => v.kind === root.kind)
      const next: ConnectView[] = [...(from < 0 ? [root, ...back] : back.slice(from)).slice(0, -1), { kind: 'signin', id: waiting.id, resume: true }]
      kept = { place, stack: next }
      cameBack.current = true
      setStack(next)
    }).catch(() => undefined)
    return () => { live = false }
  }, [api]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (kept?.place === place && leftByThePerson()) kept = undefined }, [place])

  // ---- navigation: a snapshot of the leaving view slides out while the next slides in ----
  const go = useCallback((next: ConnectView[], d: 'fwd' | 'back') => {
    const node = activeRef.current
    setLeaving(node ? { id: ++seq.current, html: node.innerHTML, kind: node.dataset.kind ?? '', dir: d } : null)
    setDir(d)
    setStack(next)
    if (signinOf(next)) kept = { place, stack: next }
    else if (kept?.place === place) kept = undefined
  }, [place])
  const push = useCallback((view: ConnectView) => { const cur = stackRef.current; if (viewKey(cur[cur.length - 1]!) !== viewKey(view)) go([...cur, view], 'fwd') }, [go])
  const pop = useCallback(() => { const cur = stackRef.current; if (cur.length > 1) go(cur.slice(0, -1), 'back') }, [go])
  const home = useCallback(() => { const cur = stackRef.current; if (cur.length > 1) go([cur[0]!], 'back') }, [go])
  useEffect(() => {
    if (!leaving) return
    const t = setTimeout(() => setLeaving(null), LEAVE_MS)
    return () => clearTimeout(t)
  }, [leaving?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  useImperativeHandle(ref, () => ({
    back() { if (stackRef.current.length > 1) { pop(); return true } return false },
    canGoBack() { return stackRef.current.length > 1 },
  }), [pop])
  useEffect(() => { onViewChange?.(top, stack.length > 1) }, [top, stack.length]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- layout: 2 columns from 420 px; the host's height follows the open view ----
  useLayoutEffect(() => {
    const el = rootRef.current
    if (!el) return
    const measure = () => { const w = el.getBoundingClientRect().width; setCols(columns === 'auto' ? (w >= TWO_COLUMNS_AT ? 2 : 1) : columns); setWide(w >= WIDE_AT) }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [columns])
  useLayoutEffect(() => {
    const node = activeRef.current
    if (layout !== 'auto' || !node) return
    const measure = () => setHeight(node.offsetHeight)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(node)
    return () => ro.disconnect()
  }, [layout, viewKey(top)]) // eslint-disable-line react-hooks/exhaustive-deps

  // A1-04: with AIs already connected this component stands low on a long page: the sign-in the person comes back to is brought into view, once, and only as far as needed
  useLayoutEffect(() => {
    if (!cameBack.current || layout !== 'auto') return
    cameBack.current = false
    activeRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [top, layout])

  const ctx: ConnectCtx = useMemo(() => ({
    api, cols, brand: brand ?? ((size: number) => <BrandIcon size={size} />), report, scanning, rescan: () => rescan(true), providers, found: foundItems(report), push, pop, home,
    connected: (o: Extract<ConnectOutcome, { ok: true }>) => { onConnected?.(o) },
    done: () => { go([{ kind: 'ways' }], 'back'); onDone?.() },
    keep: (on: boolean) => { if (on) kept = { place, stack: stackRef.current }; else if (kept?.place === place) kept = undefined },
  }), [api, cols, report, scanning, rescan, providers, push, pop, home, go, place, brand, onConnected, onDone])

  return (
    <Ctx.Provider value={ctx}>
      <div ref={rootRef} className={`cai${className ? ` ${className}` : ''}`} data-layout={layout} data-cols={cols} data-wide={wide ? '' : undefined} data-cai="">
        <div className="cai-stage" data-measured={height !== undefined ? '' : undefined} style={layout === 'auto' && height !== undefined ? { height } : undefined}>
          {leaving && <div key={`l${leaving.id}`} className="cai-view cai-leaving" data-dir={leaving.dir} data-kind={leaving.kind} aria-hidden="true" // eslint-disable-next-line react/no-danger
            dangerouslySetInnerHTML={{ __html: leaving.html }} />}
          <div key={viewKey(top)} ref={activeRef} className="cai-view" data-kind={top.kind === 'way' ? top.way : top.kind} data-enter={dir ?? undefined}>
            {top.kind === 'entry' ? <EntryView />
              : top.kind === 'ways' ? <WaysView showHead={stack.length > 1} />
              : <WayView view={top} />}
          </div>
        </div>
      </div>
    </Ctx.Provider>
  )
})
