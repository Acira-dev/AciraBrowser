// SPDX-License-Identifier: AGPL-3.0-only
// I4: "Use your coding agent". Acira hosts the person's OWN Claude Code / Codex CLI / Gemini CLI over the Agent Client Protocol (ACP,
// Apache-2.0, https://agentclientprotocol.com) as the brain of a task. The CLI keeps its own login (Acira never reads or stores it);
// it reaches the browser only through Acira's own MCP endpoint (lease + dispatcher), so every action is gated exactly like any
// other agent's. Nothing in this folder executes a browser tool or holds an authority of its own.
import { sy, type Say, type SayId } from '../say'

// R101 BE-2: BrowserOS hosts Claude Code, Codex and any "custom" ACP command (its popular list: opencode, Hermes, OpenClaw, pi, Antigravity). Acira
// hosts the same three and, beside Gemini, the two whose own CLI speaks ACP with a plain `acp` subcommand and that can be checked here: opencode and
// Hermes. (OpenClaw needs a running gateway, pi needs a community adapter package, Antigravity has no ACP command: detected, not run.)
export type AcpAgentId = 'claude' | 'codex' | 'gemini' | 'opencode' | 'hermes'
export const ACP_AGENT_IDS: readonly AcpAgentId[] = ['claude', 'codex', 'gemini', 'opencode', 'hermes']

/** The id used in `providerId` / `engine` fields: "acp:claude". */
export const ACP_PROVIDER_PREFIX = 'acp:'
export const acpProviderId = (id: AcpAgentId): string => `${ACP_PROVIDER_PREFIX}${id}`
export function parseAcpProviderId(value: unknown): AcpAgentId | undefined {
  if (typeof value !== 'string' || !value.startsWith(ACP_PROVIDER_PREFIX)) return undefined
  const id = value.slice(ACP_PROVIDER_PREFIX.length)
  return (ACP_AGENT_IDS as readonly string[]).includes(id) ? (id as AcpAgentId) : undefined
}

export interface AcpAgentDef {
  id: AcpAgentId
  /** "Claude Code" */
  name: string
  /** The command the person types in a terminal. */
  cli: string
  /** Settings label. */
  uiLabel: string
  /** Where to get it. */
  installUrl: string
  installHint: string
  loginHint: string
  /** What the "included in your plan" line says. */
  planLabel: string
  /**
   * What is proven about keeping this CLI to the browser (SEC-I4a). `limitedNote` is the full honest sentence (the engine, the audit and external readers keep it).
   * `limitedLines` is the same facts as ids, for the person: what the agent can still do by itself, what Acira does about it (R101 UI-13). Both say exactly the same things.
   */
  isolation: { verifiedVersions: string[]; verifiedNote: string; limitedNote: string; limitedLines: { can: SayId; does: SayId } }
  /**
   * How ACP is spoken. `npm`: a published adapter package (Apache-2.0) that wraps the CLI; `native`: the CLI itself has an ACP mode.
   * The adapter is run from Acira's own folder after the person pressed "Set up" (or, as a fallback, fetched by npx), never installed globally.
   */
  adapter: { kind: 'npm'; pkg: string; range: string; bin: string } | { kind: 'native'; args: string[]; altArgs?: string[] }
}

export const ACP_AGENTS: Record<AcpAgentId, AcpAgentDef> = {
  claude: {
    id: 'claude',
    name: 'Claude Code',
    cli: 'claude',
    uiLabel: 'Use Claude Code (your subscription)',
    installUrl: 'https://docs.claude.com/en/docs/claude-code/setup',
    installHint: 'Install Claude Code from the link, then come back.',
    loginHint: 'Open a terminal, run claude, and sign in with /login. Acira never sees your login.',
    planLabel: 'Claude Code plan',
    isolation: {
      // `major.minor` of the Claude Code versions whose session was inspected: the SDK's own init message listed only Acira's MCP tools (no built-in tool at all)
      verifiedVersions: ['2.1'],
      verifiedNote: "Checked on this version: its session has no file, shell or web tools of its own, only Acira's browser tools. If one ever runs, Acira stops the task.",
      limitedNote: 'Not checked on this version yet. Acira switches its own tools off and stops the task if one runs, but this version has not been verified.',
      limitedLines: { can: 'say.acp.iso.claude.can', does: 'say.acp.iso.claude.does' },
    },
    adapter: { kind: 'npm', pkg: '@agentclientprotocol/claude-agent-acp', range: '^0.107.3', bin: 'claude-agent-acp' },
  },
  codex: {
    id: 'codex',
    name: 'Codex CLI',
    cli: 'codex',
    uiLabel: 'Use Codex CLI (your ChatGPT plan)',
    installUrl: 'https://github.com/openai/codex#installing-and-running-codex-cli',
    installHint: 'Install the Codex CLI from the link, then come back.',
    loginHint: 'Open a terminal, run codex login, and sign in with ChatGPT. Acira never sees your login.',
    planLabel: 'ChatGPT plan',
    isolation: {
      verifiedVersions: [],
      verifiedNote: '',
      limitedNote: "Limited isolation. Codex's own file reading and shell cannot be fully switched off from outside, and it has not been verified. Acira turns off what it can, runs it read-only in an empty folder and stops the task if one of its own tools runs or a secret would leave, but a file on this computer could still be read.",
      limitedLines: { can: 'say.acp.iso.codex.can', does: 'say.acp.iso.codex.does' },
    },
    adapter: { kind: 'npm', pkg: '@agentclientprotocol/codex-acp', range: '^2.6.0', bin: 'codex-acp' },
  },
  gemini: {
    id: 'gemini',
    name: 'Gemini CLI',
    cli: 'gemini',
    uiLabel: 'Use Gemini CLI (your Google account)',
    installUrl: 'https://github.com/google-gemini/gemini-cli#installation',
    installHint: 'Install the Gemini CLI from the link, then come back.',
    loginHint: 'Open a terminal, run gemini, and choose Login with Google. Acira never sees your login.',
    planLabel: 'Google account',
    isolation: {
      verifiedVersions: [],
      verifiedNote: '',
      limitedNote: "Limited isolation. Gemini's own web search and file reading cannot be switched off from outside, and it has not been verified. Acira rejects every tool it asks about and stops the task if a secret would leave, but it can still search the web and read some files on its own.",
      limitedLines: { can: 'say.acp.iso.gemini.can', does: 'say.acp.iso.reject.does' },
    },
    adapter: { kind: 'native', args: ['--acp'], altArgs: ['--experimental-acp'] },
  },
  opencode: {
    id: 'opencode',
    name: 'opencode',
    cli: 'opencode',
    uiLabel: 'Use opencode (your own provider login)',
    installUrl: 'https://opencode.ai/docs/',
    installHint: 'Install opencode from the link, then come back.',
    loginHint: 'Open a terminal, run opencode auth login, and choose your provider. Acira never sees your login.',
    planLabel: 'opencode provider',
    isolation: {
      verifiedVersions: [],
      verifiedNote: '',
      limitedNote: "Limited isolation. opencode's own file, shell and web tools cannot be switched off from outside, and it has not been verified. Acira rejects every tool it asks about and stops the task if a secret would leave, but it may still read files on this computer on its own.",
      limitedLines: { can: 'say.acp.iso.tools.can', does: 'say.acp.iso.reject.does' },
    },
    adapter: { kind: 'native', args: ['acp'] },
  },
  hermes: {
    id: 'hermes',
    name: 'Hermes Agent',
    cli: 'hermes',
    uiLabel: 'Use Hermes Agent (your own model setup)',
    installUrl: 'https://hermes-agent.nousresearch.com/docs/',
    installHint: 'Install Hermes Agent from the link, then come back.',
    loginHint: 'Open a terminal, run hermes setup, and choose a provider. Acira never sees your login.',
    planLabel: 'Hermes provider',
    isolation: {
      verifiedVersions: [],
      verifiedNote: '',
      limitedNote: "Limited isolation. Hermes' own file, shell and web tools cannot be switched off from outside, and it has not been verified. Acira rejects every tool it asks about and stops the task if a secret would leave, but it may still read files on this computer on its own.",
      limitedLines: { can: 'say.acp.iso.tools.can', does: 'say.acp.iso.reject.does' },
    },
    adapter: { kind: 'native', args: ['acp'] },
  },
}

export type AcpAgentStatus =
  /** Installed, signed in (or not detectable), adapter ready: can run. */
  | 'ready'
  | 'not_installed'
  | 'needs_login'
  /** The ACP adapter package is not set up yet (one click, runs in Acira's own folder). */
  | 'needs_setup'
  /** Node.js / npm is needed to set up the adapter and was not found. */
  | 'needs_node'
  /** The installed CLI is too old to speak ACP. */
  | 'needs_update'

export interface AcpAgentView {
  id: AcpAgentId
  name: string
  label: string
  installed: boolean
  version?: string
  /** Absolute path of the CLI found on PATH. */
  path?: string
  /** Other copies of the same CLI on this computer (Claude Code: an older npm install next to a newer native one); only the newest is used. Path and the copy's own --version, nothing else. */
  otherCopies?: Array<{ path: string; version?: string }>
  login: 'signed_in' | 'signed_out' | 'unknown'
  /** The plan the CLI reports when it can say so without opening a credential file ("max"); never an e-mail address. */
  plan?: string
  adapter: 'ready' | 'needs_setup' | 'needs_node' | 'needs_update' | 'not_needed'
  status: AcpAgentStatus
  /** One honest sentence for the person: what is missing and what to do. */
  guidance: string
  installUrl: string
  /** Terminal sign-in command to copy ("claude"). */
  loginCommand?: string
  /** The person chose this agent as the engine of new tasks. */
  selected: boolean
  /** `verified`: its own tools were inspected for this version; `limited`: they cannot be fully switched off or have not been checked (OFF until the person acknowledges). */
  isolation: 'verified' | 'limited'
  isolationNote: string
  /** R101 UI-13: for a `limited` agent, the same facts as `isolationNote` in three short lines (what it can still do, what Acira does, "Not verified by Acira yet"), each an id the panel words in the person's language plus its English. Absent when `verified`. */
  isolationLines?: AcpIsolationLine[]
  /** R101 UI-13: while `status` is `needs_setup`, what the one-click "Set up" does, in three short lines (ids + English); absent otherwise. */
  setupLines?: AcpIsolationLine[]
  /** The person acknowledged the limits (needed to use a `limited` agent). */
  acknowledged: boolean
  /** MDL-1: the models the agent offered the last time it opened a session (what the model chip lists); absent until its first task or when it offers none. */
  models?: Array<{ id: string; name: string }>
  /** R101 conn: the model the agent runs on by default (its own setting; Acira sends none) and, when it reports them, its reasoning efforts (low to max) and the default one. */
  currentModel?: string
  efforts?: string[]
  currentEffort?: string
  /** MODEL-MENU: the efforts each model takes (Codex lists them per model); a model absent here takes `efforts`. */
  effortsByModel?: Record<string, string[]>
  /** MODEL-MENU2: the models are being read in the background right now (the menu shows a quiet loading row instead of an empty list). */
  loadingModels?: boolean
}

/** What a hosted agent may touch. Everything not listed is denied. */
export interface AcpCapabilityPolicy {
  /** Browser tasks only: the CLI's own file/terminal access is OFF. A sandbox folder (later) would be the only exception. */
  fs: false
  terminal: false
  /** The only MCP server the CLI may use. */
  mcpServerName: 'acira'
}

export const ACP_POLICY: AcpCapabilityPolicy = { fs: false, terminal: false, mcpServerName: 'acira' }

export interface AcpBudgets {
  /** Wall-clock for one hosted task. */
  maxWallMs: number
  /** Browser tool calls (steps) for one hosted task. */
  maxSteps: number
  /** Characters of CLI text kept per task. */
  maxOutputChars: number
}

export const DEFAULT_ACP_BUDGETS: AcpBudgets = { maxWallMs: 20 * 60 * 1000, maxSteps: 150, maxOutputChars: 200_000 }

/** One short line about a limited agent: its English and the id the panel words (apps/agent-panel `sayText`). */
export type AcpIsolationLine = { sentence: string; say: Say }

/** What the one-click "Set up" of an agent does, in three short lines (the same facts as the `guidance` of status `needs_setup`): what is added, where, and that it goes away. */
export function setupLinesFor(def: Pick<AcpAgentDef, 'id' | 'name'>): AcpIsolationLine[] {
  return def.id === 'claude'
    ? [sy('say.acp.setup.sdk.l1'), sy('say.acp.setup.sdk.l2'), sy('say.acp.setup.sdk.l3')]
    : [sy('say.acp.setup.connector.l1', { name: def.name }), sy('say.acp.setup.connector.l2'), sy('say.acp.setup.connector.l3')]
}

/** Is the keep-to-the-browser guarantee proven for this CLI at this version? `lines`: the same facts as `note`, in three short lines (limited agents only). */
export function isolationFor(def: Pick<AcpAgentDef, 'isolation'>, version: string | undefined): { level: 'verified' | 'limited'; note: string; lines: AcpIsolationLine[] } {
  const mm = version ? /^(\d+\.\d+)\./.exec(version)?.[1] : undefined
  if (mm && def.isolation.verifiedVersions.includes(mm)) return { level: 'verified', note: def.isolation.verifiedNote, lines: [] }
  const l = def.isolation.limitedLines
  return { level: 'limited', note: def.isolation.limitedNote, lines: [sy(l.can), sy(l.does), sy('say.acp.iso.unverified')] }
}
