// SPDX-License-Identifier: AGPL-3.0-only
// R101 PARITY (founder ruling, notes V7, 22 Nov 2026): the product's lists offer exactly what BrowserOS and Aside offer. Anything Acira had that NEITHER of them lists is hidden
// from every list a person sees (Add an AI, Ready to use, Coding agent, the connector catalogue, onboarding), behind this ONE allow-list. Nothing is deleted: the engine code, the
// presets, the catalogue entries and their tests stay, so one line brings an item back (remove its id below, or set HIDE_OURS_ONLY to false, or run with ACIRA_SHOW_OURS_ONLY=1).
// What "theirs" means, item by item, is in .scratch/builders/UXAUDIT/r101/PARITY.md (BrowserOS: provider templates + 45 Klavis apps + built-in and popular agents; Aside: its provider
// table, custom MCP servers, its help centre). A saved provider or connector of a hidden kind keeps working: only the lists that OFFER things are filtered.

/** false shows every hidden item again. */
export const HIDE_OURS_ONLY = true

/** True when hidden items are shown (the switch above, or ACIRA_SHOW_OURS_ONLY=1 in the environment: tests of the dormant engine use it). */
export const showOursOnly = (): boolean => !HIDE_OURS_ONLY || process.env.ACIRA_SHOW_OURS_ONLY === '1'

export const OURS_ONLY = {
  /** Provider presets (Add an AI > API key / local server). Everything else in the preset table is in BrowserOS or Aside. */
  presets: ['cohere', 'deepinfra', 'nebius', 'perplexity', 'ollama-cloud', 'sambanova', 'poe', 'novita', 'llamacpp', 'vllm', 'jan', 'koboldcpp'],
  /** Connector catalogue ids. (23 Nov, founder: "add a ton of ready-made connections": Sentry, Neon, Square and Google Slides are verified vendor servers and are offered again; the list also only offers entries verified from the vendor's own page, see isListed.) BrowserOS lists 45 apps (Atlassian covers its Jira and Confluence); Aside has no catalogue (custom MCP servers only). */
  connectors: ['circleback', 'webflow', 'miro', 'canva'],
  /** Connector platforms of the Integrations hub ("Connect many apps at once"). BrowserOS reaches its 45 apps through Klavis, so Klavis stays; Pipedream, Composio and Zapier are in neither app. */
  platforms: ['pipedream', 'composio', 'zapier'],
  /** LAND23 (founder rule): a third party between the person and the app is never offered, and no switch brings it back. */
  gateways: ['klavis', 'pipedream', 'composio', 'zapier'],
  /** AI plan sign-ins (Add an AI > Plan). BrowserOS: ChatGPT, GitHub Copilot, Qwen Code. Aside: ChatGPT, Claude, GitHub Copilot, Grok, Kimi Code, Meta, OpenRouter. No Gemini plan in either. */
  subscriptions: ['gemini'],
  /** Coding agents Acira can host. BrowserOS builds in Claude Code and Codex; Aside has no coding-agent host (its Claude and ChatGPT plans are model routes). */
  agents: ['gemini', 'opencode', 'hermes'],
  /** Programs the scan only ever LISTED ("cannot run yet"): BrowserOS has some of them as "popular agent" suggestions in its custom-agent dialog; none is a tile of its own. */
  listedPrograms: ['openclaw', 'pi', 'cursor-agent', 'goose', 'qwen', 'kimi', 'copilot', 'aider', 'amp', 'crush'],
} as const

const hidden = (list: readonly string[], id: string | undefined): boolean => !showOursOnly() && !!id && list.includes(id)

export const presetHidden = (id: string | undefined): boolean => hidden(OURS_ONLY.presets, id)
export const connectorHidden = (id: string | undefined): boolean => hidden(OURS_ONLY.connectors, id)
export const platformHidden = (id: string | undefined): boolean => (!!id && (OURS_ONLY.gateways as readonly string[]).includes(id)) || hidden(OURS_ONLY.platforms, id)
/** "Browse more connectors" (search of the public MCP registry): in neither app (both let a person add a custom MCP server by address instead). */
export const registryBrowseShown = (): boolean => showOursOnly()
export const subscriptionHidden =(id: string | undefined): boolean => hidden(OURS_ONLY.subscriptions, id)
/** `id` is an ACP agent id ('claude', 'codex', 'gemini', 'opencode', 'hermes') or the program's own name in the scan. */
export const agentHidden = (id: string | undefined): boolean => hidden(OURS_ONLY.agents, id) || hidden(OURS_ONLY.listedPrograms, id)
