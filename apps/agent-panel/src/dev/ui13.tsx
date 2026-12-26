// SPDX-License-Identifier: AGPL-3.0-only
// Dev-only (R101 UI-13): the chat's "{agent} needs your OK first" card (a coding agent with limited isolation that the person has not confirmed was asked to run a task) and the confirm sheet it
// opens, in the thread's own frame, so they can be judged in both themes at any pane width. The core's answer is the real wording of `acp_needs_ack` (packages/agent-core src/acp/host.ts).
// `npm run dev` -> /ui13.html?theme=dark|light&w=368&open=1
import { createRoot } from 'react-dom/client'
import '@browser/fonts.css'
import 'virtual:browser/root-tokens.css'
import '@browser/styles/buttons.css'
import '@browser/styles/kbd.css'
import '@browser/styles/panels.css'
import '@browser/styles/transient.css'
import '@browser/components/PanelParts.css'
import '@browser/components/Segmented.css'
import '@browser/components/LineIcon.css'
import 'virtual:browser/agent.css'
import '@browser/styles/box-field.css'
import '@browser/styles/active-border.css'
import '@browser/styles/neutral-primary.css'
import '../ui/styles.css'
import '../ui/page.css'
import '../ui/thread.css'
import '../ui/cards.css'
import './premium-sheets'
import { describeError, ErrorCard } from '../chat/ChatError'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { applyAppearance } from '../ui/tokens'

const q = new URLSearchParams(location.search)
applyAppearance(q.get('theme') === 'dark')

const NOTE = "Limited isolation. Codex's own file reading and shell cannot be fully switched off from outside, and it has not been verified. Acira turns off what it can, runs it read-only in an empty folder and stops the task if one of its own tools runs or a secret would leave, but a file on this computer could still be read."
const LINES = [
  { sentence: 'Its own file reading and shell cannot be fully switched off, so a file on this computer could still be read.', say: { id: 'say.acp.iso.codex.can' } },
  { sentence: 'Acira turns off what it can, runs it read-only in an empty folder, and stops the task if one of its own tools runs or a secret would leave.', say: { id: 'say.acp.iso.codex.does' } },
  { sentence: 'Not verified by Acira yet.', say: { id: 'say.acp.iso.unverified' } },
]
setIpcForTests({
  available: true,
  invoke: (async (name: string) => {
    if (name === 'acp.status') return { engine: '', agents: [{ id: 'codex', name: 'Codex CLI', label: 'x', status: 'ready', installed: true, login: 'signed_in', isolation: 'limited', isolationNote: NOTE, isolationLines: LINES, acknowledged: false, selected: false }] }
    return { engine: 'codex', agents: [] }
  }) as unknown as IpcClient['invoke'],
  onChunk: () => () => undefined,
  onEvent: () => () => undefined,
  onShell: (() => () => undefined) as never,
} as never)

// what the core says when the task is sent: the code, the agent's id, and the engine's own long sentence (which the card never shows)
const view = describeError(`acp_needs_ack: codex: ${NOTE} Choose it in Settings > Model > Your coding agent and confirm that you understand, then try again.`)
const w = Number(q.get('w') ?? 368)

createRoot(document.getElementById('root')!).render(
  <div className="app" style={{ minHeight: '100vh', boxSizing: 'border-box', padding: 24, background: 'var(--surface)', ['--ap-gutter' as string]: '16px' }}>
    <div style={{ width: w }}>
      <ErrorCard view={view} onRetry={() => undefined} role="status" />
    </div>
  </div>,
)

if (q.get('open') === '1') {
  void (async () => {
    await new Promise(r => setTimeout(r, 500))
    ;(Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Review') as HTMLButtonElement | undefined)?.click()
  })()
}
