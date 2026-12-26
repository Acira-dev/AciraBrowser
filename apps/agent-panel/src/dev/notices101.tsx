// SPDX-License-Identifier: AGPL-3.0-only
// Dev-only (R101 land, founder 22 Nov: "the information icon is literally flying up ... the same thing is happening in a ton of other notifications"): every "icon + text" notice of the agent UI
// in the panel's own frame, with a short text, a long text that wraps and a text with an action, so the icon's alignment can be judged in both themes and at any pane width.
// `npm run dev` -> /notices101.html?theme=dark|light&w=368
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
import '../chat/composer.css'
import '../ui/r101.css'
import '../ui/r101-card.css'
import '../ui/r101-edges.css'
import '@browser/features/connect-ai/connect-ai.css'
import { Check, Glyph } from '@browser/features/connect-ai/parts'
import { Info } from '@/ui/icons'
import { applyAppearance } from '../ui/tokens'

const q = new URLSearchParams(location.search)
applyAppearance(q.get('theme') === 'dark')
const w = Number(q.get('w') ?? 368)

const SHORT = 'Copied.'
const MEDIUM = 'Ollama is connected. Use it for new chats?'
const LONG = 'Ollama is connected and its model qwen3:8b answers. Use it for new chats from now on, so you do not have to pick it each time you start one?'

/** The panel's own toast, markup as in app/App.tsx (the browser's toast card: .t-toast, .t-lead + .t-glyph, .t-text, .t-actions). */
function Toast({ text, action }: { text: string; action?: string }) {
  return (
    <div className="ap-toast-wrap" style={{ position: 'static', pointerEvents: 'auto', padding: 0 }}>
      <div className="ap-toast t-toast" role="status" data-has-action={action ? "" : undefined}>
        <span className="t-lead"><span className="t-glyph"><Info size={16} /></span><button type="button" className="t-close ap-toast__close" aria-label="Dismiss" /></span>
        <span className="t-text">{text}</span>
        {action && <span className="t-actions"><button type="button" className="toast-action ap-toast__action">{action}</button></span>}
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <div className="app ap-app" data-theme={q.get('theme') === 'dark' ? 'dark' : 'light'} data-surface="side" style={{ width: w, padding: 16, display: 'flex', flexDirection: 'column', gap: 14, background: 'var(--bg, var(--raised))' }}>
    <h4 className="ap-sub" style={{ margin: 0 }}>Panel toast</h4>
    <Toast text={SHORT} />
    <Toast text={MEDIUM} action="Use for new chats" />
    <Toast text={LONG} action="Use for new chats" />
    <h4 className="ap-sub" style={{ margin: 0 }}>Connect status line</h4>
    <div className="cai-status ok" role="status"><Check /><span>Connected · Using Ollama<small className="cai-status-sub">You can change the model later in Settings.</small></span></div>
    <div className="cai-status ok" role="status"><Check /><span>Connected · Using Ollama</span></div>
    <div className="cai-status bad" role="alert"><Glyph name="AlertTriangle" /><span>Claude Code cannot use Acira&apos;s browser tools (it has no web-address tool server). Update Claude Code, then try again.<small className="cai-status-sub">Sign in with claude, then try again.</small></span></div>
    <div className="cai-status bad" role="alert"><Glyph name="AlertTriangle" /><span>The key was not accepted.</span></div>
  </div>,
)
