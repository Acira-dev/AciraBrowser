// SPDX-License-Identifier: AGPL-3.0-only
// R101 PARITY (founder ruling V7, 22 Nov 2026): the lists a person sees offer exactly what BrowserOS and Aside offer. What only Acira had is hidden behind the one allow-list in
// src/ours-only.ts (nothing deleted: the engine, the tables and their tests stay). This file pins, item by item, what "theirs" is (with who has it and where it was read), that every
// visible item is on that list, that every hidden item is not, that detection does not surface hidden agents / keys / servers, and that one switch brings them back.
import { afterEach, describe, expect, it } from 'vitest'
import { CATALOG } from '../../src/mcp/connector-catalog'
import { agentHidden, connectorHidden, HIDE_OURS_ONLY, OURS_ONLY, presetHidden, showOursOnly, subscriptionHidden } from '../../src/ours-only'
import { detectOnComputer } from '../../src/providers/detect'
import { presetViews, PROVIDER_PRESETS } from '../../src/providers/presets'
import { SUBSCRIPTION_IDS } from '../../src/providers/subscriptions/defs'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

/** Provider presets that BrowserOS (apps/app/lib/llm-providers/providerTemplates.ts) or Aside (the pi-ai provider table in its daemon; docs.aside.com/help/ai) offers. */
const THEIRS_PRESETS: Record<string, string> = {
  azure: 'BrowserOS azure; Aside azure',
  bedrock: 'BrowserOS bedrock; Aside amazon-bedrock',
  vertex: 'Aside google-vertex',
  mistral: 'Aside mistral',
  groq: 'Aside groq',
  cerebras: 'Aside cerebras',
  together: 'Aside together',
  fireworks: 'Aside fireworks',
  baseten: 'Aside baseten',
  nvidia: 'Aside nvidia',
  deepseek: 'Aside deepseek',
  xai: 'Aside xai (docs: API key list)',
  moonshot: 'BrowserOS moonshot; Aside moonshotai(-cn)',
  zai: 'Aside zai, zai-coding-cn',
  minimax: 'Aside minimax, minimax-cn',
  qwen: 'Aside qwen-token-plan(-cn, -individual)',
  huggingface: 'Aside huggingface',
  vercel: 'Aside vercel-ai-gateway (docs: API key list)',
  'cloudflare-gateway': 'Aside cloudflare-ai-gateway (docs: API key list)',
  'cloudflare-workers': 'Aside cloudflare-workers-ai',
  custom: 'BrowserOS openai-compatible (address, key, headers)',
  'ant-ling': 'Aside ant-ling',
  'kimi-coding': 'Aside kimi-coding',
  opencode: 'Aside opencode (OpenCode Zen)',
  'opencode-go': 'Aside opencode-go',
  xiaomi: 'Aside xiaomi + xiaomi-token-plan-sgp/-cn/-ams',
  meta: 'Aside meta (API key)',
}

/** BrowserOS's 45 Klavis apps (apps/server/src/api/services/klavis/catalog.ts) that have a catalogue entry here, by our id. Aside has no catalogue (custom MCP servers only). */
const THEIRS_CONNECTORS: Record<string, string> = {
  gmail: 'Gmail',
  'google-calendar': 'Google Calendar',
  'google-docs': 'Google Docs',
  'google-drive': 'Google Drive',
  'google-sheets': 'Google Sheets',
  slack: 'Slack',
  notion: 'Notion',
  airtable: 'Airtable',
  atlassian: 'Jira + Confluence',
  github: 'GitHub',
  gitlab: 'GitLab',
  linear: 'Linear',
  figma: 'Figma',
  clickup: 'ClickUp',
  asana: 'Asana',
  supabase: 'Supabase',
  vercel: 'Vercel',
  postman: 'Postman',
  stripe: 'Stripe',
  cloudflare: 'Cloudflare',
  box: 'Box',
  hubspot: 'HubSpot',
  posthog: 'PostHog',
  mixpanel: 'Mixpanel',
  resend: 'Resend',
  intercom: 'Intercom',
  'cal-com': 'Cal.com',
  wordpress: 'WordPress',
  dropbox: 'Dropbox',
  mem0: 'Mem0',
  discord: 'Discord',
}

const withShow = async <T>(on: boolean, fn: () => T | Promise<T>): Promise<T> => {
  const before = process.env.ACIRA_SHOW_OURS_ONLY
  if (on) process.env.ACIRA_SHOW_OURS_ONLY = '1'
  else delete process.env.ACIRA_SHOW_OURS_ONLY
  try {
    return await fn()
  } finally {
    if (before === undefined) delete process.env.ACIRA_SHOW_OURS_ONLY
    else process.env.ACIRA_SHOW_OURS_ONLY = before
  }
}

afterEach(() => {
  delete process.env.ACIRA_SHOW_OURS_ONLY
})

describe('provider presets', () => {
  it('the visible list is exactly what BrowserOS and Aside offer', () => {
    const visible = presetViews().map((p) => p.id).sort()
    expect(visible).toEqual(Object.keys(THEIRS_PRESETS).sort())
  })

  it('every preset in the table is either theirs or on the hidden list (and nothing is both)', () => {
    for (const p of PROVIDER_PRESETS) expect(p.id in THEIRS_PRESETS !== (OURS_ONLY.presets as readonly string[]).includes(p.id), `${p.id}`).toBe(true)
    for (const id of OURS_ONLY.presets) expect(PROVIDER_PRESETS.some((p) => p.id === id), `${id} exists`).toBe(true)
  })

  it('the hidden presets are still in the table (the engine keeps them) and a switch lists them again', async () => {
    expect(HIDE_OURS_ONLY).toBe(true)
    for (const id of OURS_ONLY.presets) expect(presetHidden(id)).toBe(true)
    const all = await withShow(true, () => presetViews().map((p) => p.id))
    expect(all).toHaveLength(PROVIDER_PRESETS.length)
    for (const id of OURS_ONLY.presets) expect(all).toContain(id)
    expect(showOursOnly()).toBe(false)
  })
})

/** 23 Nov (founder: add a ton of ready-made connections): verified vendor servers beyond BrowserOS's list, and the works-in-your-signed-in-tab rows (R101 connectors). */
const ADDED_ON_REQUEST = ['attio', 'granola', 'zoominfo', 'brex', 'ramp', 'mercury', 'xero', 'pagerduty', 'jam', 'fireflies', 'netlify', 'sentry', 'neon', 'square', 'google-slides', 'monday', 'salesforce']

describe('connector catalogue', () => {
  it('the visible catalogue is what BrowserOS offers (that has an entry here) plus what the founder asked to add', () => {
    const visible = CATALOG.filter((c) => !connectorHidden(c.id)).map((c) => c.id).sort()
    expect(visible).toEqual([...Object.keys(THEIRS_CONNECTORS), ...ADDED_ON_REQUEST].sort())
  })

  it('every catalogue entry is theirs or hidden, the hidden ones all exist, and nothing is both', () => {
    for (const c of CATALOG) expect([c.id in THEIRS_CONNECTORS, (OURS_ONLY.connectors as readonly string[]).includes(c.id), ADDED_ON_REQUEST.includes(c.id)].filter(Boolean).length, c.id).toBe(1)
    for (const id of OURS_ONLY.connectors) expect(CATALOG.some((c) => c.id === id), `${id} exists`).toBe(true)
  })
})

describe('plans and coding agents', () => {
  it('only the Gemini plan is hidden (BrowserOS: ChatGPT, Copilot, Qwen Code; Aside: ChatGPT, Claude, Copilot, Grok, Kimi, Meta, OpenRouter)', () => {
    const shown = SUBSCRIPTION_IDS.filter((id) => !subscriptionHidden(id))
    expect(shown).toEqual(['chatgpt', 'chatgpt-codex', 'claude', 'copilot', 'openrouter', 'xai', 'kimi', 'qwen', 'meta'])
  })

  it('Claude Code and Codex are the only hosted agents offered (BrowserOS built-in types: claude, codex, custom)', () => {
    for (const id of ['claude', 'codex']) expect(agentHidden(id), id).toBe(false)
    for (const id of ['gemini', 'opencode', 'hermes', 'openclaw', 'pi', 'cursor-agent', 'goose', 'qwen', 'kimi', 'copilot', 'aider', 'amp', 'crush']) expect(agentHidden(id), id).toBe(true)
  })
})

describe('what the scan surfaces', () => {
  const FILES = ['/bin/claude', '/bin/codex', '/bin/gemini', '/bin/opencode', '/bin/hermes', '/bin/openclaw', '/bin/cursor-agent', '/bin/aider']
  const scan = (env: NodeJS.ProcessEnv) => {
    const ran: string[] = []
    const run = async (file: string, args: string[]) => {
      ran.push(`${file} ${args.join(' ')}`)
      return { code: 0, stdout: args[0] === '--version' ? '1.0.0' : '', stderr: '', timedOut: false }
    }
    const f: typeof fetch = async (input) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url === 'http://127.0.0.1:8080/v1/models') return json({ data: [{ id: 'qwen3-8b' }] })
      if (url === 'http://127.0.0.1:8080/props') return json({ default_generation_settings: { n_ctx: 32768 } })
      if (url === 'http://127.0.0.1:11434/api/tags') return json({ models: [{ name: 'qwen3:8b', model: 'qwen3:8b', size: 5_200_000_000, details: { family: 'qwen3' } }] })
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    }
    return detectOnComputer({ platform: 'linux', home: '/home/u', env: { PATH: '/bin', ...env }, fetch: f, run, exists: (p) => FILES.includes(p) }).then((r) => ({ r, ran }))
  }
  const KEYS = { PERPLEXITY_API_KEY: 'pplx-0123456789abcdef', NOVITA_API_KEY: 'nv-0123456789abcdef', COHERE_API_KEY: 'co-0123456789abcdef', MISTRAL_API_KEY: 'mi-0123456789abcdef', OPENCODE_API_KEY: 'oc-0123456789abcdef' }

  it('finds only Claude Code and Codex, the keys of providers that are offered, and Ollama; nothing hidden is looked for or run', async () => {
    const { r, ran } = await withShow(false, () => scan(KEYS))
    expect(r.agents.map((a) => a.id).sort()).toEqual(['claude', 'codex'])
    expect(r.keys.map((k) => k.id).sort()).toEqual(['mistral', 'opencode'])
    expect(r.servers.map((s) => s.id)).toEqual(['ollama'])
    for (const hidden of ['gemini', 'opencode', 'hermes', 'openclaw', 'cursor-agent', 'aider']) expect(ran.some((c) => c.includes(`/bin/${hidden}`)), `${hidden} is not run`).toBe(false)
  })

  it('with the switch on the scan finds the hidden ones again (the engine is dormant, not deleted)', async () => {
    const { r } = await withShow(true, () => scan(KEYS))
    for (const id of ['gemini', 'opencode', 'hermes', 'openclaw', 'cursor-agent', 'aider']) expect(r.agents.map((a) => a.id), id).toContain(id)
    expect(r.keys.map((k) => k.id)).toEqual(expect.arrayContaining(['perplexity', 'novita', 'cohere']))
    expect(r.servers.map((s) => s.id)).toContain('llamacpp')
  })
})
