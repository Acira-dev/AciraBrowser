// SPDX-License-Identifier: AGPL-3.0-only
// Dev-only harness (`/dsnb6.html?scene=card|subs&theme=dark`): the limits card as the panel draws it (portaled into #root), and a helper row with a markdown line. Synthetic data only.
import { createRoot } from 'react-dom/client'
import { createPortal } from 'react-dom'
import './allCss'
import '../features/model/modelchip.css'
import type { RunEvent } from '@contracts'
import { LimitsCard } from '@browser/features/usage/LimitsCard'
import { limitsOf } from '@browser/features/usage/usage'
import { SubagentsBlock } from '../run/SubagentsBlock'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, runsStore } from '../state/runs'
import { applyAppearance } from '../ui/tokens'

const q = new URLSearchParams(location.search)
const dark = q.get('theme') === 'dark'
setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as unknown as IpcClient)
appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', surface: 'side', settingsLoaded: true }))
const model = limitsOf({ view: { windows: [{ id: 'w', label: { kind: 'weekly' }, scope: 'quota', unit: 'percent', usedFraction: 0, show: 'left', resetsAt: Date.now() + 6 * 86400000 + 23 * 3600000 } as never], state: q.get('stale') === '1' ? 'stale' : 'ok', canRefresh: true } }, { used: 0, limit: 400, held: 0, left: 400, resetsAt: Date.parse('2027-01-01') })
const e = (seq: number, o: Record<string, unknown>): RunEvent => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 10, ...o }) as RunEvent
const home = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
ingestEvents([e(1, { type: 'run.state', state: 'running' }),
  e(2, { type: 'worker.state', workerId: 'w1', label: 'Helper 1', profile: home, state: 'done', goal: 'First book', site: 'books.toscrape.com', startedAt: Date.now() - 8000, endedAt: Date.now(), resultLine: 'The first book on the [Books to Scrape homepage](https://books.toscrape.com/) is **A Light in the Attic**, at `£51.77`.' }),
  e(3, { type: 'worker.state', workerId: 'w2', label: 'Helper 2', profile: home, state: 'running', goal: 'Quotes', site: 'quotes.toscrape.com', startedAt: Date.now() - 8000 })])
document.body.style.margin = '0'
applyAppearance(dark)
const root = document.getElementById('root')!
root.setAttribute('data-theme', dark ? 'dark' : 'light')
createRoot(root).render(q.get('scene') === 'subs'
  ? <div className="ap-app" data-surface="side" style={{ width: 380, padding: 16 }}><SubagentsBlock run={runsStore.get().runs.r1!} /></div>
  : <><div className="ap-app" data-surface="side" style={{ width: 380, height: 360 }} />{createPortal(<LimitsCard id="lc" model={model} aiName="ChatGPT" style={{ left: 40, top: 20 }} />, root)}</>)
requestAnimationFrame(() => applyAppearance(dark))
