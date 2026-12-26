// Dev-only: the card kinds that need an engine state to be seen in the app (offline, a limit, credits, a saved file, a plan limit, too many tasks, a remembered note), drawn with the panel's own components.
// `npm run dev` -> /kinds.html?theme=dark|light&w=378&lang=de
import { createRoot } from 'react-dom/client'
import '@browser/fonts.css'
import 'virtual:browser/root-tokens.css'
import '@browser/styles/buttons.css'
import 'virtual:browser/agent.css'
import '../ui/styles.css'
import '../ui/page.css'
import '../ui/thread.css'
import '../ui/cards.css'
import './premium-sheets'
import { ChatError } from '../chat/ChatError'
import { LimitCard } from '../run/LimitCard'
import { FileCard } from '../run/FileCard'
import { PlanLimitNotice } from '../run/planNotice'
import { applyAppearance } from '../ui/tokens'
import { applyPanelLanguage } from '../ui/tr'
import { setIpcForTests, type IpcClient } from '../ipc/client'

const q = new URLSearchParams(location.search)
applyAppearance(q.get('theme') === 'dark')
if (q.get('lang')) { applyPanelLanguage(q.get('lang')); document.documentElement.lang = q.get('lang')!; document.documentElement.dir = q.get('lang') === 'ar' ? 'rtl' : 'ltr' }
setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
const run = { runId: 'r1', chatId: 'c1', state: 'done', timeline: [], steps: 14, workers: {}, tabs: {}, cards: {}, approvals: {}, notices: [] } as never
const file = { name: 'Travel costs 2026.xlsx', path: '/Users/x/Downloads/Travel costs 2026.xlsx', format: 'xlsx', bytes: 48211, summary: '12 rows', folder: 'Downloads' } as never
const Box = ({ children, label }: { children: React.ReactNode; label: string }) => <div style={{ display: 'grid', gap: 6 }}><small style={{ opacity: .6 }}>{label}</small>{children}</div>
createRoot(document.getElementById('root')!).render(
  <div className="app au ap-app" data-theme={q.get('theme') === 'dark' ? 'dark' : 'light'} data-surface="side" style={{ width: Number(q.get('w') ?? 378), padding: 14, display: 'grid', gap: 16, background: 'var(--surface)' }}>
    <Box label="offline"><ChatError error={new Error('Failed to fetch')} onRetry={() => undefined} /></Box>
    <Box label="rate limit"><ChatError error={new Error('429 rate limit exceeded')} onRetry={() => undefined} /></Box>
    <Box label="limit"><LimitCard run={run} limit={'max_steps' as never} onContinue={() => undefined} /></Box>
    <Box label="credits / plan"><PlanLimitNotice limit="included_ai" /></Box>
    <Box label="file"><FileCard file={file} /></Box>
  </div>,
)
