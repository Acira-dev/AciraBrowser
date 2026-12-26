// SPDX-License-Identifier: AGPL-3.0-only
// Dev-only (R101 UI-2; the provider table is presets101.json, generated from the core's presetViews() so this file imports nothing from agent-core): the shared Connect component in its three hosts, with a scripted ConnectApi, drawn with the browser's real CSS and tokens. Never part of the production build.
// `npm run dev` -> /connect101.html?host=setup|panel|settings&theme=dark|light&setup=1&chosen=hermes&path=connect;way:key;provider:anthropic;type:sk-ant-x;submit&found=1&fail=1
// path steps (clicked in order, 450 ms apart): connect | way:<found|plan|key|agents|local|other> | provider:<id> | plan:<id> | type:<text> | submit | back | click:<css selector>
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
import '../ui/styles.css'
import '../ui/page.css'
import { ConnectAI, ToneImage, entriesFrom, type AgentRow, type ConnectApi, type FoundReport, type PlanView } from '@browser/features/connect-ai'
import lightSymbol from '@browser/../public/acira-symbol.svg?url'
import darkSymbol from '@browser/../public/acira-symbol-white.svg?url'
import presets from './presets101.json'
import { applyAppearance } from '../ui/tokens'

const q = new URLSearchParams(location.search)
applyAppearance(q.get('theme') === 'dark')
const host = q.get('host') ?? 'panel'
const found = q.get('found') !== '0'
const fail = q.get('fail') === '1'
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

const REPORT: FoundReport = found ? {
  servers: [{ id: 'ollama', name: 'Ollama', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', status: 'running', models: [{ id: 'qwen3:8b' }, { id: 'llama3.2' }] }],
  agents: [{ id: 'claude', name: 'Claude Code', login: 'signed_in', plan: 'Max plan', supported: true, acpId: 'claude' }, { id: 'codex', name: 'Codex', login: 'signed_in', supported: true, acpId: 'codex' }, { id: 'hermes', name: 'Hermes Agent', login: 'unknown', supported: true, acpId: 'hermes' }],
  keys: [],
} : { servers: [], agents: [], keys: [] }

const plan = (id: string, name: string, plans: string, extra: Partial<PlanView> = {}): PlanView => ({ id, name, button: `Sign in with ${name}`, plans, method: 'browser', keyOnly: false, status: 'none', ...extra })
const plans: Record<string, PlanView> = Object.fromEntries([
  plan('chatgpt', 'ChatGPT', 'x'), plan('chatgpt-codex', 'ChatGPT (Codex)', 'Plus, Pro'), plan('claude', 'Claude', 'Claude Pro or Max'), plan('copilot', 'GitHub Copilot', 'Copilot', { method: 'device' }),
  plan('gemini', 'Gemini', 'Google'), plan('openrouter', 'OpenRouter', 'credits', { keyOnly: true }), plan('xai', 'Grok', 'SuperGrok', { method: 'device' }), plan('kimi', 'Kimi', 'Kimi Code', { method: 'device' }),
].map(p => [p.id, p]))
let pendingSince = 0

// the three plain lines the core sends for a limited agent (packages/agent-core src/acp/types.ts `limitedLines`, wording in say.ts)
const NOT_VERIFIED = { text: 'Not verified by Acira yet.', say: { id: 'say.acp.iso.unverified' } }
const CODEX_LINES = [{ text: 'Its own file reading and shell cannot be fully switched off, so a file on this computer could still be read.', say: { id: 'say.acp.iso.codex.can' } }, { text: 'Acira turns off what it can, runs it read-only in an empty folder, and stops the task if one of its own tools runs or a secret would leave.', say: { id: 'say.acp.iso.codex.does' } }, NOT_VERIFIED]
const GEMINI_LINES = [{ text: 'Its own web search and file reading cannot be switched off, so it can still search the web and read some files on its own.', say: { id: 'say.acp.iso.gemini.can' } }, { text: 'Acira rejects every tool it asks about and stops the task if a secret would leave.', say: { id: 'say.acp.iso.reject.does' } }, NOT_VERIFIED]
const HERMES_LINES = [{ text: 'Its own file, shell and web tools cannot be switched off, so it may still read files on this computer on its own.', say: { id: 'say.acp.iso.tools.can' } }, GEMINI_LINES[1]!, NOT_VERIFIED]
const CODEX_SETUP = [{ text: 'Acira adds a small connector for Codex CLI in its own folder.', say: { id: 'say.acp.setup.connector.l1', p: { name: 'Codex CLI' } } }, { text: 'Nothing is installed globally on your computer.', say: { id: 'say.acp.setup.connector.l2' } }, { text: 'It is removed with Acira.', say: { id: 'say.acp.setup.connector.l3' } }]
const agents: AgentRow[] = [
  { id: 'claude', name: 'Claude Code', status: 'ready', selected: false, limited: false, plan: 'Max plan', version: '2.1.119' },
  { id: 'codex', name: 'Codex', status: q.get('setup') === '1' ? 'needs_setup' : 'ready', selected: false, limited: true, caution: true, version: '0.133.0', lines: CODEX_LINES, ...(q.get('setup') === '1' ? { setupLines: CODEX_SETUP } : {}) },
  { id: 'gemini', name: 'Gemini CLI', status: 'needs_setup', selected: false, limited: true, caution: true, lines: GEMINI_LINES },
  { id: 'opencode', name: 'opencode', status: 'not_installed', selected: false, limited: true, caution: true, installUrl: 'https://opencode.ai' },
  { id: 'hermes', name: 'Hermes Agent', status: 'ready', selected: q.get('chosen') === 'hermes', limited: q.get('chosen') !== 'hermes', caution: true, lines: HERMES_LINES, loginCommand: 'hermes login' },
]

const api: ConnectApi = {
  detect: async () => REPORT,
  providers: async () => entriesFrom(presets as never),
  plans: async () => Object.values(plans).map(p => (p.status === 'pending' && Date.now() - pendingSince > 6000 ? { ...p, status: fail ? 'error' : 'connected', error: fail ? 'The sign-in page closed before it finished.' : undefined, pending: undefined, account: 'jo***@example.com' } as PlanView : p)),
  async signIn(id) { pendingSince = Date.now(); plans[id] = { ...plans[id]!, status: 'pending', pending: plans[id]!.method === 'device' ? { userCode: 'WDJB-MJHT', verificationUri: 'https://example.test/device' } : { authUrl: 'https://example.test/auth', acceptsPaste: id === 'claude' } }; return plans[id]! },
  async pasteCode(id) { return plans[id]! },
  async cancelSignIn(id) { plans[id] = { ...plans[id]!, status: 'none', pending: undefined } },
  async finishPlan() { return { ok: true } },
  openPage() { /* dev: nothing */ },
  async connectProvider(entry, values) {
    await wait(1100)
    const key = values.apiKey ?? ''
    if (fail || key.startsWith('bad')) return { ok: false, reason: `${entry.name} does not recognise this key.`, next: 'Check for a missing character or a space, or make a new key.', keyBad: true }
    return { ok: true, model: 'Claude Sonnet 4.5' }
  },
  async useFound(item) { await wait(900); return fail ? { ok: false, reason: 'Claude Code could not be started.', next: 'Open it once in a terminal.' } : { ok: true, using: item.type === 'agent' ? item.agent.name : 'Ollama' } },
  agents: async () => agents,
  useAgent: async () => { await wait(700); return { ok: true, using: 'Codex' } },
  setupAgent: async () => { await wait(900); return { ok: true } },
}

const brand = (size: number) => <ToneImage light={lightSymbol} dark={darkSymbol} size={size} />
const start = (q.get('start') ?? (host === 'panel' ? 'entry' : 'ways')) as 'entry' | 'ways'

function Frame() {
  if (host === 'setup') {
    return (
      <div style={{ width: 440, background: 'var(--surface)', ...(q.get('h') ? { height: Number(q.get('h')) } : { minHeight: 316 }) }}>
        <ConnectAI api={api} start={start} layout={q.get('h') ? 'fill' : 'auto'} brand={brand} />
      </div>
    )
  }
  if (host === 'settings') {
    return (
      <div style={{ width: 640, background: 'var(--surface)' }}>
        <div style={{ font: '560 13px/20px var(--font-ui)', marginBottom: 8 }}>Add an AI</div>
        <ConnectAI api={api} start="ways" layout="auto" brand={brand} />
      </div>
    )
  }
  const w = Number(q.get('w') ?? 400)
  return (
    <div style={{ width: w, height: 600, background: 'var(--surface)', borderRadius: 8, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <div style={{ height: 44, flex: 'none', display: 'flex', alignItems: 'center', padding: '0 16px', font: '500 13px/16px var(--font-ui)' }}>New chat</div>
      <div style={{ flex: 1, minHeight: 0, padding: '8px 16px 16px' }}>
        <ConnectAI api={api} start={start} layout="fill" brand={brand} />
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<div style={{ padding: 24, display: 'inline-block' }}><Frame /></div>)

// scripted clicks
const steps = (q.get('path') ?? '').split(';').map(s => s.trim()).filter(Boolean)
void (async () => {
  for (const s of steps) {
    await wait(Number(q.get('gap') ?? 450))
    const [kind, ...rest] = s.split(':'), arg = rest.join(':')
    const click = (sel: string) => (document.querySelector(sel) as HTMLElement | null)?.click()
    if (kind === 'connect') click('.cai-entry .acira-button')
    else if (kind === 'way') click(`.cai-tile[data-way="${arg}"]`)
    else if (kind === 'provider') click(`.cai-prow[data-provider="${arg}"]`)
    else if (kind === 'plan') click(`.cai-prow[data-plan="${arg}"]`)
    else if (kind === 'submit') click('button[type=submit]:not([disabled])')
    else if (kind === 'back') click('.cai-back')
    else if (kind === 'click') click(arg)
    else if (kind === 'type') {
      const input = document.querySelector('.cai-field input') as HTMLInputElement | null
      if (input) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, arg); input.dispatchEvent(new Event('input', { bubbles: true })) }
    }
  }
})()
