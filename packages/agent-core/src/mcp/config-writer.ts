// SPDX-License-Identifier: AGPL-3.0-only
// One-click "Connect" for external agents: writes ONE `acira` entry into the agent's own MCP config.
// Adapted from agent-mcp-manager (MIT, Copyright (c) 2026 Dani Akash; see ./vendor/agent-mcp-manager/LICENSE):
// the per-client config paths, top-level keys and entry shapes below come from its
// `src/_catalog/client-configs.ts` (Claude Code needs an explicit `type: "http"`, Codex uses `http_headers`,
// VS Code uses `servers`, Windsurf uses `serverUrl`, Zed uses `context_servers`), cross-checked against each client's own documentation
// (Gemini CLI `httpUrl`, Zed `url` + `headers`, OpenClaw `mcp.servers.<name>` with `transport: "streamable-http"`). The library itself is NOT
// used: it needs jsonc/toml/yaml packages that agent-core does not depend on, so TOML and YAML are edited as text (only the `acira` entry).
// Second batch of clients (OpenCode, Antigravity, VS Code Insiders, Cline, Goose, Kiro, Roo Code, Amazon Q, Trae, LibreChat, Witsy, Enconvo,
// BoltAI, Tome): paths and shapes from the same catalog, re-checked against the clients' own docs where they were reachable (see each def's
// `note` for the ones that could not be verified).
//
// Writing another program's config is a user-confirmed action. `planConnect` returns the exact file and entry
// for the confirm dialog (token masked); `applyConnect` is only called after the user confirms. Writes are
// atomic (temp file + rename) and keep a timestamped backup of the previous file.
// Two kinds of client:
//   http    the entry holds Acira's address and the access token (disclosed: the token sits in plain text in that agent's config);
//   bridge  (Claude Desktop and the stdio-only agents) the entry launches the Acira bridge program (mcp/bridge/acira-mcp-bridge.cjs); the config
//           holds NO address and NO token: the bridge reads the current port and its token from Acira's discovery file (discovery.ts), so a changed
//           port never goes stale. In the installed app the entry is `<AciraAgentic.exe> --acira-mcp-bridge --client <name>` (BRIDGE_FLAG): no Node
//           runtime is needed and the RunAsNode fuse stays off.

import { randomBytes } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export type HarnessId =
  | 'claude-code'
  | 'claude-desktop'
  | 'codex'
  | 'cursor'
  | 'vscode'
  | 'gemini-cli'
  | 'windsurf'
  | 'zed'
  | 'openclaw'
  | 'opencode'
  | 'antigravity'
  | 'vscode-insiders'
  | 'cline'
  | 'goose'
  | 'kiro'
  | 'roo-code'
  | 'amazon-q'
  | 'trae'
  | 'librechat'
  | 'witsy'
  | 'enconvo'
  | 'boltai'
  | 'tome'

export const HARNESSES: ReadonlyArray<{ id: HarnessId; name: string }> = [
  { id: 'claude-code', name: 'Claude Code' },
  { id: 'claude-desktop', name: 'Claude Desktop' },
  { id: 'codex', name: 'Codex' },
  { id: 'cursor', name: 'Cursor' },
  { id: 'vscode', name: 'VS Code' },
  { id: 'gemini-cli', name: 'Gemini CLI' },
  { id: 'windsurf', name: 'Windsurf' },
  { id: 'zed', name: 'Zed' },
  { id: 'openclaw', name: 'OpenClaw' },
  { id: 'opencode', name: 'OpenCode' },
  { id: 'antigravity', name: 'Antigravity' },
  { id: 'vscode-insiders', name: 'VS Code Insiders' },
  { id: 'cline', name: 'Cline' },
  { id: 'goose', name: 'Goose' },
  { id: 'kiro', name: 'Kiro' },
  { id: 'roo-code', name: 'Roo Code' },
  { id: 'amazon-q', name: 'Amazon Q' },
  { id: 'trae', name: 'Trae' },
  { id: 'librechat', name: 'LibreChat' },
  { id: 'witsy', name: 'Witsy' },
  { id: 'enconvo', name: 'Enconvo' },
  { id: 'boltai', name: 'BoltAI' },
  { id: 'tome', name: 'Tome' },
]

/** The first nine are the popular ones the panel shows up front; the rest sit under "More agents". */
export const POPULAR_HARNESS_COUNT = 9

export const ENTRY_NAME = 'acira'

export interface PathContext {
  home: string
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  /** How to launch the Acira bridge (stdio clients). Absent: bridge clients cannot be connected from here. */
  bridge?: BridgeLaunch
}

/**
 * The command-line flag that makes Acira's own executable act as the stdio bridge (`AciraAgentic.exe --acira-mcp-bridge --client <name>`).
 * The installed program has the RunAsNode fuse burned OFF, so ELECTRON_RUN_AS_NODE is not an option there: desktop/main.cjs recognizes this flag
 * first thing and runs desktop/agent/acira-mcp-bridge.cjs on stdin/stdout instead of starting the browser (desktop/agent/bridge-mode.cjs).
 * The same string is in main.cjs and bridge-mode.cjs (tests keep the three equal).
 */
export const BRIDGE_FLAG = '--acira-mcp-bridge'

/**
 * `command args...` that starts the bridge: the installed Acira executable with BRIDGE_FLAG (packaged builds: needs no Node and no fuse), or in
 * development `node`/Electron-as-node plus the script.
 */
export interface BridgeLaunch {
  command: string
  /** `[BRIDGE_FLAG]` for the installed executable, else `[<bridge script>]`. `--client <name>` is appended per harness. */
  args: string[]
  env?: Record<string, string>
  /** The bridge program's file (the .mcpb bundle carries its source). Absent: `args[0]` is the script. */
  script?: string
}

/**
 * How a stdio agent launches the bridge here. Installed app: the executable itself with BRIDGE_FLAG. Development under Electron: Electron as
 * node (the dev binary keeps that fuse) plus the script; plain node: node plus the script. No script and not installed: no bridge.
 */
export function bridgeLaunch(o: { electron: boolean; packaged: boolean; execPath: string; script?: string }): BridgeLaunch | undefined {
  if (o.electron && o.packaged) return { command: o.execPath, args: [BRIDGE_FLAG], ...(o.script ? { script: o.script } : {}) }
  if (!o.script) return undefined
  return o.electron ? { command: o.execPath, args: [o.script], env: { ELECTRON_RUN_AS_NODE: '1' }, script: o.script } : { command: o.execPath, args: [o.script], script: o.script }
}

export function defaultPathContext(): PathContext {
  return { home: os.homedir(), platform: process.platform, env: process.env }
}

/** How a YAML client keeps its servers: one top-level block, one child per server (text surgery, see the YAML helpers below). */
interface YamlSpec {
  /** Top-level key that holds the server map ('extensions' for Goose, 'mcpServers' for LibreChat). */
  top: string
  /** The lines of the entry, relative to indent 0 (the first line is `acira:`). */
  entry(ctx: PathContext, url: string, token: string): string[] | undefined
}

interface HarnessDef {
  id: HarnessId
  name: string
  format: 'json' | 'toml' | 'yaml'
  /** Path of keys to the server map ('mcpServers', or ['mcp','servers'] for OpenClaw). JSON clients only. */
  keyPath: string[]
  /** A client whose file has two layouts (OpenCode 1.x vs 2): where to write, judged from the existing file. */
  pick?(doc: Record<string, unknown>): string[]
  /** Other places an existing `acira` entry may be (read, scan, disconnect). */
  alsoRead?: string[][]
  yaml?: YamlSpec
  /** The client's own file must already exist (it creates it on first run with settings we must not shadow). */
  requireFile?: string
  /** Shown on the confirm dialog: what Acira could not verify about this client. */
  note?: string
  kind: 'http' | 'bridge'
  /** Field of the entry that holds the address (http clients). */
  urlKey: string
  /** The file is JSONC / JSON5 in practice: comments are not kept on rewrite (a backup is made). */
  commented?: boolean
  file(ctx: PathContext): string
  restartHint: string
  /** What the entry looks like for an http client. */
  entry?(url: string, token: string, keyPath: string[]): Record<string, unknown>
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` })

/** Where an editor/app keeps per-user data: %APPDATA%, ~/Library/Application Support, or $XDG_CONFIG_HOME (~/.config). */
function appData(c: PathContext): string {
  if (c.platform === 'win32') return c.env.APPDATA || path.join(c.home, 'AppData', 'Roaming')
  if (c.platform === 'darwin') return path.join(c.home, 'Library', 'Application Support')
  return c.env.XDG_CONFIG_HOME || path.join(c.home, '.config')
}

/** VS Code-family extension storage: <appData>/<Code variant>/User/globalStorage/<extension>/settings/<file>. */
function extensionSettings(variant: string, extension: string, fileName: string) {
  return (c: PathContext) => path.join(appData(c), variant, 'User', 'globalStorage', extension, 'settings', fileName)
}

/** The first file of these that exists, else the first one (the one Acira would create). */
function firstExisting(candidates: string[]): string {
  return candidates.find((p) => existsSync(p)) ?? candidates[0]!
}

/** A YAML scalar the client reads back as the same string. */
const yq = (v: string) => JSON.stringify(v)

/** The OpenCode layout: V2 keeps servers under mcp.servers, V1 directly under mcp. */
const OPENCODE_V2 = ['mcp', 'servers']
const OPENCODE_V1 = ['mcp']

const HARNESS_DEFS: Record<HarnessId, HarnessDef> = {
  'claude-code': {
    id: 'claude-code',
    name: 'Claude Code',
    format: 'json',
    keyPath: ['mcpServers'],
    kind: 'http',
    urlKey: 'url',
    file: (c) => path.join(c.env.CLAUDE_CONFIG_DIR || c.home, '.claude.json'),
    restartHint: 'Restart Claude Code once so it loads the new server.',
    entry: (url, token) => ({ url, headers: bearer(token), type: 'http' }),
  },
  'claude-desktop': {
    id: 'claude-desktop',
    name: 'Claude Desktop',
    format: 'json',
    keyPath: ['mcpServers'],
    kind: 'bridge',
    urlKey: 'url',
    file: (c) => {
      if (c.platform === 'win32') return path.join(c.env.APPDATA || path.join(c.home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')
      if (c.platform === 'darwin') return path.join(c.home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
      return path.join(c.env.XDG_CONFIG_HOME || path.join(c.home, '.config'), 'Claude', 'claude_desktop_config.json')
    },
    restartHint: 'Quit and reopen Claude Desktop so it loads the new server.',
  },
  codex: {
    id: 'codex',
    name: 'Codex',
    format: 'toml',
    keyPath: ['mcp_servers'],
    kind: 'http',
    urlKey: 'url',
    file: (c) => path.join(c.env.CODEX_HOME || path.join(c.home, '.codex'), 'config.toml'),
    restartHint: 'Restart Codex once so it loads the new server.',
  },
  cursor: {
    id: 'cursor',
    name: 'Cursor',
    format: 'json',
    keyPath: ['mcpServers'],
    kind: 'http',
    urlKey: 'url',
    file: (c) => path.join(c.home, '.cursor', 'mcp.json'),
    restartHint: 'Restart Cursor (or reload its MCP settings) so it loads the new server.',
    entry: (url, token) => ({ url, headers: bearer(token), type: 'http' }),
  },
  vscode: {
    id: 'vscode',
    name: 'VS Code',
    format: 'json',
    keyPath: ['servers'],
    kind: 'http',
    urlKey: 'url',
    commented: true,
    file: (c) => {
      if (c.platform === 'win32') return path.join(c.env.APPDATA || path.join(c.home, 'AppData', 'Roaming'), 'Code', 'User', 'mcp.json')
      if (c.platform === 'darwin') return path.join(c.home, 'Library', 'Application Support', 'Code', 'User', 'mcp.json')
      return path.join(c.env.XDG_CONFIG_HOME || path.join(c.home, '.config'), 'Code', 'User', 'mcp.json')
    },
    restartHint: 'Reload VS Code so it loads the new server (Copilot agent mode lists it under Tools).',
    entry: (url, token) => ({ url, headers: bearer(token), type: 'http' }),
  },
  'gemini-cli': {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    format: 'json',
    keyPath: ['mcpServers'],
    kind: 'http',
    urlKey: 'httpUrl',
    file: (c) => path.join(c.home, '.gemini', 'settings.json'),
    restartHint: 'Restart Gemini CLI (or run /mcp reload) so it loads the new server.',
    entry: (url, token) => ({ httpUrl: url, headers: bearer(token) }),
  },
  windsurf: {
    id: 'windsurf',
    name: 'Windsurf',
    format: 'json',
    keyPath: ['mcpServers'],
    kind: 'http',
    urlKey: 'serverUrl',
    file: (c) => path.join(c.home, '.codeium', 'windsurf', 'mcp_config.json'),
    restartHint: 'Refresh the MCP list in Windsurf (Cascade > MCP) so it loads the new server.',
    entry: (url, token) => ({ serverUrl: url, headers: bearer(token) }),
  },
  zed: {
    id: 'zed',
    name: 'Zed',
    format: 'json',
    keyPath: ['context_servers'],
    kind: 'http',
    urlKey: 'url',
    commented: true,
    file: (c) => (c.platform === 'win32' ? path.join(c.env.APPDATA || path.join(c.home, 'AppData', 'Roaming'), 'Zed', 'settings.json') : path.join(c.env.XDG_CONFIG_HOME || path.join(c.home, '.config'), 'zed', 'settings.json')),
    restartHint: 'Zed picks the new context server up on its own; check Settings > AI > MCP Servers for a green dot.',
    entry: (url, token) => ({ url, headers: bearer(token) }),
  },
  openclaw: {
    id: 'openclaw',
    name: 'OpenClaw',
    format: 'json',
    keyPath: ['mcp', 'servers'],
    kind: 'http',
    urlKey: 'url',
    commented: true,
    file: (c) => c.env.OPENCLAW_CONFIG_PATH || path.join(c.home, '.openclaw', 'openclaw.json'),
    restartHint: 'Run `openclaw mcp reload` (or restart OpenClaw) so it loads the new server.',
    entry: (url, token) => ({ url, transport: 'streamable-http', headers: bearer(token) }),
  },
  opencode: {
    id: 'opencode',
    name: 'OpenCode',
    format: 'json',
    keyPath: OPENCODE_V2,
    pick: (doc) => {
      const mcp = doc.mcp
      if (mcp && typeof mcp === 'object' && !Array.isArray(mcp)) {
        const m = mcp as Record<string, unknown>
        if (m.servers && typeof m.servers === 'object' && !Array.isArray(m.servers)) return OPENCODE_V2
        // 1.x layout: server names directly under "mcp", each with a type of local/remote
        if (Object.values(m).some((v) => v && typeof v === 'object' && ['local', 'remote'].includes(String((v as Record<string, unknown>).type)))) return OPENCODE_V1
      }
      return OPENCODE_V2
    },
    alsoRead: [OPENCODE_V1],
    kind: 'http',
    urlKey: 'url',
    commented: true,
    file: (c) => {
      const dir = path.join(c.platform === 'win32' ? path.join(c.home, '.config') : c.env.XDG_CONFIG_HOME || path.join(c.home, '.config'), 'opencode')
      const json = path.join(dir, 'opencode.json')
      const jsonc = path.join(dir, 'opencode.jsonc')
      return !existsSync(json) && existsSync(jsonc) ? jsonc : json
    },
    restartHint: 'Restart OpenCode so it loads the new server (/mcps lists it).',
    note: 'Acira writes the OpenCode 2 layout (mcp.servers) unless your file already uses the 1.x layout (servers directly under "mcp"). "oauth": false keeps OpenCode from starting an OAuth sign-in against this local address.',
    entry: (url, token, kp) => ({ type: 'remote', url, ...(kp.length === 1 ? { enabled: true } : {}), oauth: false, headers: bearer(token) }),
  },
  antigravity: {
    id: 'antigravity',
    name: 'Antigravity',
    format: 'json',
    keyPath: ['mcpServers'],
    kind: 'http',
    urlKey: 'serverUrl',
    file: (c) => path.join(c.home, '.gemini', 'config', 'mcp_config.json'),
    restartHint: 'In Antigravity open Manage MCP Servers and refresh (or restart it) so it loads the new server.',
    entry: (url, token) => ({ serverUrl: url, headers: bearer(token) }),
  },
  'vscode-insiders': {
    id: 'vscode-insiders',
    name: 'VS Code Insiders',
    format: 'json',
    keyPath: ['servers'],
    kind: 'http',
    urlKey: 'url',
    commented: true,
    file: (c) => path.join(appData(c), 'Code - Insiders', 'User', 'mcp.json'),
    restartHint: 'Reload VS Code Insiders so it loads the new server (Copilot agent mode lists it under Tools).',
    entry: (url, token) => ({ url, headers: bearer(token), type: 'http' }),
  },
  cline: {
    id: 'cline',
    name: 'Cline',
    format: 'json',
    keyPath: ['mcpServers'],
    kind: 'http',
    urlKey: 'url',
    file: extensionSettings('Code', 'saoudrizwan.claude-dev', 'cline_mcp_settings.json'),
    restartHint: 'Open Cline > MCP Servers and refresh (or reload VS Code) so it loads the new server.',
    note: "This is the Cline VS Code extension's settings file. Cline CLI uses ~/.cline/data/settings/cline_mcp_settings.json: use the snippet there.",
    entry: (url, token) => ({ type: 'streamableHttp', url, headers: bearer(token), disabled: false, autoApprove: [] }),
  },
  goose: {
    id: 'goose',
    name: 'Goose',
    format: 'yaml',
    keyPath: [],
    kind: 'bridge',
    urlKey: 'url',
    file: (c) => (c.platform === 'win32' ? path.join(c.env.APPDATA || path.join(c.home, 'AppData', 'Roaming'), 'Block', 'goose', 'config', 'config.yaml') : path.join(c.platform === 'darwin' ? path.join(c.home, '.config') : c.env.XDG_CONFIG_HOME || path.join(c.home, '.config'), 'goose', 'config.yaml')),
    requireFile: 'Goose has not created its config file yet. Run Goose once, then connect it from here.',
    restartHint: 'Restart Goose (or toggle the extension under Settings > Extensions) so it loads the new one.',
    note: 'Goose starts the Acira bridge program as a command-line extension, so no address or token goes into its config.',
    yaml: {
      top: 'extensions',
      entry: (ctx) => {
        const b = ctx.bridge
        if (!b) return undefined
        const args = [...b.args, '--client', 'Goose']
        return [
          `${ENTRY_NAME}:`,
          '  enabled: true',
          '  type: stdio',
          `  name: ${ENTRY_NAME}`,
          '  description: "Acira browser: the browser Acira runs (its rules, approvals and Stop apply)"',
          `  cmd: ${yq(b.command)}`,
          '  args:',
          ...args.map((a) => `    - ${yq(a)}`),
          ...(b.env && Object.keys(b.env).length ? ['  envs:', ...Object.entries(b.env).map(([k, v]) => `    ${k}: ${yq(v)}`)] : []),
          '  timeout: 300',
        ]
      },
    },
  },
  kiro: {
    id: 'kiro',
    name: 'Kiro',
    format: 'json',
    keyPath: ['mcpServers'],
    kind: 'http',
    urlKey: 'url',
    file: (c) => path.join(c.home, '.kiro', 'settings', 'mcp.json'),
    restartHint: 'Kiro reloads MCP settings on save; reconnect the server in its MCP panel if it shows disconnected.',
    entry: (url, token) => ({ url, headers: bearer(token) }),
  },
  'roo-code': {
    id: 'roo-code',
    name: 'Roo Code',
    format: 'json',
    keyPath: ['mcpServers'],
    kind: 'http',
    urlKey: 'url',
    file: extensionSettings('Code', 'rooveterinaryinc.roo-cline', 'mcp_settings.json'),
    restartHint: 'Roo Code reloads this file on save; open its MCP Servers view (or reload VS Code) to see the new server.',
    entry: (url, token) => ({ type: 'streamable-http', url, headers: bearer(token) }),
  },
  'amazon-q': {
    id: 'amazon-q',
    name: 'Amazon Q',
    format: 'json',
    keyPath: ['mcpServers'],
    kind: 'bridge',
    urlKey: 'url',
    file: (c) => path.join(c.home, '.aws', 'amazonq', 'mcp.json'),
    restartHint: 'Start a new `q chat` session so it loads the new server.',
    note: 'Amazon Q starts the Acira bridge program (stdio), so no address or token goes into its config.',
  },
  trae: {
    id: 'trae',
    name: 'Trae',
    format: 'json',
    keyPath: ['mcpServers'],
    kind: 'bridge',
    urlKey: 'url',
    file: (c) => path.join(appData(c), 'Trae', 'User', 'mcp.json'),
    restartHint: 'Restart Trae so it loads the new server.',
    note: 'Trae starts the Acira bridge program (stdio), so no address or token goes into its config.',
  },
  librechat: {
    id: 'librechat',
    name: 'LibreChat',
    format: 'yaml',
    keyPath: [],
    kind: 'http',
    urlKey: 'url',
    file: (c) =>
      firstExisting([
        ...(c.env.LIBRECHAT_CONFIG_DIR ? [path.join(c.env.LIBRECHAT_CONFIG_DIR, 'LibreChat', 'librechat.yaml')] : []),
        path.join(c.home, 'LibreChat', 'librechat.yaml'),
      ]),
    requireFile: 'Acira could not find librechat.yaml (looked in ~/LibreChat and $LIBRECHAT_CONFIG_DIR/LibreChat). Add the entry to the librechat.yaml your install uses with the snippet.',
    restartHint: 'Restart LibreChat so it re-reads librechat.yaml.',
    note: 'LibreChat reaches the Acira address from where it runs: a Docker install may need host.docker.internal instead of 127.0.0.1.',
    yaml: {
      top: 'mcpServers',
      entry: (_ctx, url, token) => [`${ENTRY_NAME}:`, '  type: streamable-http', `  url: ${yq(url)}`, '  headers:', `    Authorization: ${yq(`Bearer ${token}`)}`],
    },
  },
  witsy: {
    id: 'witsy',
    name: 'Witsy',
    format: 'json',
    keyPath: ['mcpServers'],
    kind: 'bridge',
    urlKey: 'url',
    file: (c) => path.join(appData(c), 'Witsy', 'settings.json'),
    restartHint: 'Restart Witsy so it loads the new server.',
    note: "Witsy still reads this older mcpServers map next to its own server list (checked in Witsy's source: command + args). Witsy rewrites settings.json when its MCP settings change; Acira's entry is kept.",
  },
  enconvo: {
    id: 'enconvo',
    name: 'Enconvo',
    format: 'json',
    keyPath: ['mcpServers'],
    kind: 'bridge',
    urlKey: 'url',
    file: (c) => path.join(c.home, '.config', 'enconvo', 'mcp_config.json'),
    restartHint: 'Restart Enconvo so it loads the new server.',
    note: "Port of the BrowserOS catalog entry; Acira could not check it against Enconvo. If Acira does not show up after a restart, add it in Enconvo's MCP settings with the snippet.",
  },
  boltai: {
    id: 'boltai',
    name: 'BoltAI',
    format: 'json',
    keyPath: ['mcpServers'],
    kind: 'bridge',
    urlKey: 'url',
    file: (c) => path.join(c.home, '.boltai', 'mcp.json'),
    restartHint: 'Restart BoltAI so it loads the new server.',
    note: "Port of the BrowserOS catalog entry; Acira could not check it against BoltAI. If Acira does not show up after a restart, add it in BoltAI's MCP settings with the snippet.",
  },
  tome: {
    id: 'tome',
    name: 'Tome',
    format: 'json',
    keyPath: ['mcpServers'],
    kind: 'bridge',
    urlKey: 'url',
    file: (c) => path.join(c.home, '.tome', 'mcp_config.json'),
    restartHint: 'Restart Tome so it loads the new server.',
    note: "Port of the BrowserOS catalog entry; Acira could not check it against Tome. If Acira does not show up after a restart, add it in Tome's MCP settings with the snippet.",
  },
}

/** Where an installed agent leaves its footprint (from the catalog's installCheckPaths). */
export function installPaths(id: HarnessId, ctx: PathContext = defaultPathContext()): string[] {
  const winAppData = ctx.env.APPDATA || path.join(ctx.home, 'AppData', 'Roaming')
  switch (id) {
    case 'claude-code':
      return [path.join(ctx.env.CLAUDE_CONFIG_DIR || path.join(ctx.home, '.claude'))]
    case 'claude-desktop':
      return [path.dirname(HARNESS_DEFS['claude-desktop'].file(ctx))]
    case 'codex':
      return [ctx.env.CODEX_HOME || path.join(ctx.home, '.codex')]
    case 'cursor':
      return [path.join(ctx.home, '.cursor'), ...(ctx.platform === 'win32' ? [path.join(winAppData, 'Cursor')] : [])]
    case 'vscode':
      return [path.dirname(path.dirname(HARNESS_DEFS.vscode.file(ctx)))]
    case 'gemini-cli':
      return [path.join(ctx.home, '.gemini')]
    case 'windsurf':
      return [path.join(ctx.home, '.codeium', 'windsurf')]
    case 'zed':
      return [path.dirname(HARNESS_DEFS.zed.file(ctx))]
    case 'openclaw':
      return [path.dirname(HARNESS_DEFS.openclaw.file(ctx))]
    case 'opencode':
      return [path.dirname(HARNESS_DEFS.opencode.file(ctx)), path.join(ctx.home, '.opencode'), path.join(ctx.home, '.local', 'share', 'opencode')]
    case 'antigravity':
      return [path.join(ctx.home, '.gemini', 'antigravity'), path.join(ctx.home, '.gemini', 'config')]
    case 'vscode-insiders':
      return [path.join(appData(ctx), 'Code - Insiders')]
    case 'cline':
      return [path.join(appData(ctx), 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev'), path.join(ctx.home, '.cline')]
    case 'goose':
      return [path.dirname(HARNESS_DEFS.goose.file(ctx))]
    case 'kiro':
      return [path.join(ctx.home, '.kiro')]
    case 'roo-code':
      return [path.join(appData(ctx), 'Code', 'User', 'globalStorage', 'rooveterinaryinc.roo-cline')]
    case 'amazon-q':
      return [path.join(ctx.home, '.aws', 'amazonq')]
    case 'trae':
      return [path.join(appData(ctx), 'Trae')]
    case 'librechat':
      return [path.dirname(HARNESS_DEFS.librechat.file(ctx))]
    case 'witsy':
      return [path.join(appData(ctx), 'Witsy')]
    case 'enconvo':
      return [path.join(ctx.home, '.config', 'enconvo')]
    case 'boltai':
      return [path.join(ctx.home, '.boltai')]
    case 'tome':
      return [path.join(ctx.home, '.tome')]
  }
}

export function isHarnessId(v: unknown): v is HarnessId {
  return typeof v === 'string' && v in HARNESS_DEFS
}

export function harnessName(id: HarnessId): string {
  return HARNESS_DEFS[id].name
}

/** `bridge` harnesses launch the Acira bridge instead of holding an address and a token. */
export function harnessKind(id: HarnessId): 'http' | 'bridge' {
  return HARNESS_DEFS[id].kind
}

export function configPath(id: HarnessId, ctx: PathContext = defaultPathContext()): string {
  return HARNESS_DEFS[id].file(ctx)
}

// ---------------------------------------------------------------------------------------------------------------
// Entry text
// ---------------------------------------------------------------------------------------------------------------

export const TOKEN_PLACEHOLDER = '<new token, shown once>'

function tomlEntry(url: string, token: string): string {
  return `[mcp_servers.${ENTRY_NAME}]\nurl = ${JSON.stringify(url)}\nhttp_headers = { Authorization = ${JSON.stringify(`Bearer ${token}`)} }\n`
}

/** The entry for a bridge client: the program to launch, nothing secret. */
function bridgeEntry(def: HarnessDef, ctx: PathContext): Record<string, unknown> | undefined {
  const b = ctx.bridge
  if (!b) return undefined
  return { command: b.command, args: [...b.args, '--client', def.name], ...(b.env && Object.keys(b.env).length ? { env: b.env } : {}) }
}

function entryFor(def: HarnessDef, ctx: PathContext, url: string, token: string, keyPath: string[] = def.keyPath): Record<string, unknown> | undefined {
  return def.kind === 'bridge' ? bridgeEntry(def, ctx) : def.entry!(url, token, keyPath)
}

/** Where to write: the layout the existing file already uses (OpenCode 1.x vs 2), else the default. */
function keyPathFor(def: HarnessDef, doc?: Record<string, unknown>): string[] {
  return (doc && def.pick ? def.pick(doc) : undefined) ?? def.keyPath
}

/** An existing `acira` entry and where it sits (the writer's layout first, then the other layouts the client knows). */
function findEntry(def: HarnessDef, doc: Record<string, unknown>): { keyPath: string[]; servers: Record<string, unknown>; entry: unknown } | undefined {
  for (const kp of [keyPathFor(def, doc), def.keyPath, ...(def.alsoRead ?? [])]) {
    const servers = getPath(doc, kp)
    if (servers && ENTRY_NAME in servers) return { keyPath: kp, servers, entry: servers[ENTRY_NAME] }
  }
  return undefined
}

const BRIDGE_MISSING = '(the Acira bridge program was not found; use "Connect" in Acira)'

function yamlText(def: HarnessDef, ctx: PathContext, url: string, token: string): string | undefined {
  const lines = def.yaml!.entry(ctx, url, token)
  return lines ? `${def.yaml!.top}:\n${lines.map((l) => `  ${l}`).join('\n')}\n` : undefined
}

/** Nested read: doc.a.b ... as an object, or undefined. */
function getPath(doc: Record<string, unknown>, keyPath: string[]): Record<string, unknown> | undefined {
  let cur: unknown = doc
  for (const k of keyPath) {
    if (!cur || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[k]
  }
  return cur && typeof cur === 'object' && !Array.isArray(cur) ? (cur as Record<string, unknown>) : undefined
}

/** Nested write: creates the objects on the way. Returns the server map. */
function ensurePath(doc: Record<string, unknown>, keyPath: string[]): Record<string, unknown> {
  let cur = doc
  for (const k of keyPath) {
    const next = cur[k]
    if (!next || typeof next !== 'object' || Array.isArray(next)) cur[k] = {}
    cur = cur[k] as Record<string, unknown>
  }
  return cur
}

function nested(keyPath: string[], leaf: Record<string, unknown>): Record<string, unknown> {
  return keyPath.reduceRight<Record<string, unknown>>((acc, k) => ({ [k]: acc }), leaf)
}

export const NOT_RUNNING_HINT =
  'If your agent says it cannot connect, Acira is not running: start the Acira browser and try again (the endpoint only exists while Acira runs, on 127.0.0.1).'

export interface Snippets {
  claudeCode: string
  codex: string
  /** Cursor-style `mcpServers` JSON (Claude Code project files, Cursor, many others). */
  json: string
  geminiCli: string
  windsurf: string
  vscode: string
  zed: string
  openclaw: string
  /** Claude Desktop: launches the bridge (no address, no token). Absent when the bridge location is unknown. */
  claudeDesktop?: string
  /** Per harness: the text the panel copies. */
  byHarness: Record<HarnessId, string>
  /** Shown next to every snippet. */
  hint: string
}

/** The exact snippet a user can paste by hand (also the "Other" row). Shell and TOML snippets carry the not-running hint as a comment. */
export function manualSnippets(url: string, token: string, bridge?: BridgeLaunch): Snippets {
  const note = `# ${NOT_RUNNING_HINT}`
  const claudeCode = `${note}\nclaude mcp add --transport http ${ENTRY_NAME} ${url} --header "Authorization: Bearer ${token}"`
  const codex = `${note}\n${tomlEntry(url, token)}`
  const geminiCli = `${note}\ngemini mcp add --transport http --header "Authorization: Bearer ${token}" ${ENTRY_NAME} ${url}`
  const jsonOf = (id: HarnessId): string => JSON.stringify(nested(HARNESS_DEFS[id].keyPath, { [ENTRY_NAME]: HARNESS_DEFS[id].entry!(url, token, HARNESS_DEFS[id].keyPath) }), null, 2)
  const ctx: PathContext = { ...defaultPathContext(), ...(bridge ? { bridge } : {}) }
  const desktop = bridge ? JSON.stringify(nested(HARNESS_DEFS['claude-desktop'].keyPath, { [ENTRY_NAME]: bridgeEntry(HARNESS_DEFS['claude-desktop'], ctx) }), null, 2) : undefined
  const snippets: Omit<Snippets, 'byHarness' | 'hint'> = {
    claudeCode,
    codex,
    json: jsonOf('cursor'),
    geminiCli,
    windsurf: jsonOf('windsurf'),
    vscode: jsonOf('vscode'),
    zed: jsonOf('zed'),
    openclaw: jsonOf('openclaw'),
    ...(desktop ? { claudeDesktop: desktop } : {}),
  }
  const byHarness = {} as Record<HarnessId, string>
  for (const { id } of HARNESSES) {
    const def = HARNESS_DEFS[id]
    if (id === 'claude-code') byHarness[id] = claudeCode
    else if (id === 'codex') byHarness[id] = codex
    else if (id === 'gemini-cli') byHarness[id] = geminiCli
    else if (def.format === 'yaml') byHarness[id] = yamlText(def, ctx, url, token) ?? BRIDGE_MISSING
    else if (def.kind === 'bridge') {
      const e = bridgeEntry(def, ctx)
      byHarness[id] = e ? JSON.stringify(nested(def.keyPath, { [ENTRY_NAME]: e }), null, 2) : BRIDGE_MISSING
    } else byHarness[id] = jsonOf(id)
  }
  return { ...snippets, byHarness, hint: NOT_RUNNING_HINT }
}

// ---------------------------------------------------------------------------------------------------------------
// Plan (for the confirm dialog)
// ---------------------------------------------------------------------------------------------------------------

export interface ConnectPlan {
  harness: HarnessId
  name: string
  file: string
  fileExists: boolean
  format: 'json' | 'toml' | 'yaml'
  /** Exact entry that will be written. The token is a placeholder here, never a real secret. */
  entryText: string
  existingEntry: boolean
  /** The file has comments or odd formatting that a rewrite will not keep (a backup is made). */
  rewritesFormatting: boolean
  /** The file cannot be edited safely; use the manual snippet. */
  blocked?: string
  restartHint: string
  disclosure: string
  /** `bridge`: the entry launches the Acira bridge and holds no address or token. */
  kind: 'http' | 'bridge'
  /** After the person confirms, Acira may rewrite ONLY this entry's address if its port changes later. */
  keepsAddressCurrent: boolean
  /** What Acira could not verify about this client, or a detail worth knowing before confirming. */
  note?: string
}

export const TOKEN_DISCLOSURE =
  'The access token is written in plain text into that agent\'s own config file. Acira keeps only a hash of it. The agent still needs your lease in Acira before it can do anything.'

export const BRIDGE_DISCLOSURE =
  'The entry only launches the Acira bridge program: no address and no token are written into that agent\'s config. The bridge reads Acira\'s current address and this agent\'s access token from a private file in your home folder (~/.acira/mcp.json). The agent still needs your lease in Acira before it can do anything.'

export const ADDRESS_CONSENT =
  'If Acira\'s local port changes later (the usual one was busy), Acira updates only this entry\'s address in that file, with a backup. Nothing else in the file is touched.'

export async function readText(file: string): Promise<string | undefined> {
  try {
    return await fs.readFile(file, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
}

/** Strips // and /* *\/ comments and trailing commas outside strings (VS Code's mcp.json is JSONC). */
export function stripJsonc(src: string): string {
  let out = ''
  let i = 0
  let inStr = false
  while (i < src.length) {
    const c = src[i]!
    const n = src[i + 1]
    if (inStr) {
      out += c
      if (c === '\\') {
        out += src[i + 1] ?? ''
        i += 2
        continue
      }
      if (c === '"') inStr = false
      i++
      continue
    }
    if (c === '"') {
      inStr = true
      out += c
      i++
    } else if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i++
    } else if (c === '/' && n === '*') {
      i += 2
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++
      i += 2
    } else {
      out += c
      i++
    }
  }
  // trailing commas before } or ]
  return out.replace(/,(\s*[}\]])/g, '$1')
}

interface ParsedJson {
  doc: Record<string, unknown>
  hadComments: boolean
}

function parseJsonConfig(raw: string | undefined): ParsedJson {
  if (raw === undefined || raw.trim() === '') return { doc: {}, hadComments: false }
  try {
    const v = JSON.parse(raw)
    if (v && typeof v === 'object' && !Array.isArray(v)) return { doc: v as Record<string, unknown>, hadComments: false }
    throw new Error('not an object')
  } catch {
    const v = JSON.parse(stripJsonc(raw)) // throws if it is really broken
    if (v && typeof v === 'object' && !Array.isArray(v)) return { doc: v as Record<string, unknown>, hadComments: true }
    throw new Error('Config file is not a JSON object.')
  }
}

// TOML text surgery: remove [mcp_servers.acira] and its sub-tables, append the new block.
const TABLE_HEADER = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/

function tomlHeaderIsEntry(header: string): boolean {
  const parts = header.split('.').map((p) => p.trim().replace(/^["']|["']$/g, ''))
  return parts[0] === 'mcp_servers' && parts[1] === ENTRY_NAME
}

export function removeTomlEntry(raw: string): { text: string; removed: boolean } {
  const lines = raw.split(/\r?\n/)
  const out: string[] = []
  let skipping = false
  let removed = false
  for (const line of lines) {
    const m = TABLE_HEADER.exec(line)
    if (m) skipping = tomlHeaderIsEntry(m[1]!)
    if (skipping) {
      removed = true
      continue
    }
    out.push(line)
  }
  return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '') + (out.length ? '\n' : ''), removed }
}

function tomlHasInlineMcpServers(raw: string): boolean {
  return /^\s*mcp_servers\s*=/m.test(raw)
}

export function readTomlEntry(raw: string): { url?: string; token?: string } | undefined {
  const lines = raw.split(/\r?\n/)
  let inEntry = false
  let found = false
  const body: string[] = []
  for (const line of lines) {
    const m = TABLE_HEADER.exec(line)
    if (m) {
      inEntry = tomlHeaderIsEntry(m[1]!)
      if (inEntry) found = true
      continue
    }
    if (inEntry) body.push(line)
  }
  if (!found) return undefined
  const text = body.join('\n')
  const url = /^\s*url\s*=\s*"([^"]*)"/m.exec(text)?.[1]
  const token = /Authorization\s*=\s*"Bearer\s+([^"]+)"/.exec(text)?.[1]
  return { url, token }
}

// ---------------------------------------------------------------------------------------------------------------
// YAML text surgery (Goose config.yaml, librechat.yaml): ONE child of ONE top-level block. No YAML library: every other byte of the file stays as
// it was. A file it cannot edit that way (tabs, several documents, the block written inline, the key twice) is left alone and the person gets the
// snippet to paste instead.
// ---------------------------------------------------------------------------------------------------------------

interface YamlLocation {
  state: 'absent' | 'block' | 'empty_flow' | 'blocked'
  reason?: string
  /** Index of the `top:` line. */
  topLine: number
  /** First line after the block (trailing blank and comment lines excluded). */
  end: number
  /** Indent of the block's children. */
  indent: string
  children: Array<{ name: string; start: number; end: number }>
}

const YAML_BLANK_OR_COMMENT = /^\s*(#.*)?$/
export const YAML_UNSAFE = 'This YAML file uses a layout Acira cannot edit safely (tabs, several documents, or the block written inline), so it will not touch it. Add the entry by hand with the snippet.'

function yamlSplit(raw: string): { lines: string[]; eol: string } {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  const lines = raw.split(/\r?\n/)
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return { lines, eol }
}

function escapeRe(v: string): string {
  return v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function locateYaml(lines: string[], top: string): YamlLocation {
  const none: YamlLocation = { state: 'absent', topLine: -1, end: -1, indent: '  ', children: [] }
  const blocked = (reason: string): YamlLocation => ({ ...none, state: 'blocked', reason })
  let firstContent = -1
  let marks = 0
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!
    if (/^[ \t]*\t/.test(l)) return blocked('tab')
    if (firstContent < 0 && !YAML_BLANK_OR_COMMENT.test(l)) firstContent = i
    if (/^(---|\.\.\.)(\s|$)/.test(l)) {
      marks++
      if (i !== firstContent) return blocked('documents')
    }
  }
  if (marks > 1) return blocked('documents')
  const topRe = new RegExp(`^(["']?)${escapeRe(top)}\\1\\s*:(.*)$`)
  const hits: Array<{ i: number; rest: string }> = []
  lines.forEach((l, i) => {
    const m = topRe.exec(l)
    if (m) hits.push({ i, rest: (m[2] ?? '').replace(/(^|\s)#.*$/, '').trim() })
  })
  if (hits.length === 0) return none
  if (hits.length > 1) return blocked('twice')
  const { i: topLine, rest } = hits[0]!
  if (rest !== '' && rest !== '{}') return blocked('inline')
  let end = lines.length
  for (let j = topLine + 1; j < lines.length; j++) {
    const l = lines[j]!
    if (YAML_BLANK_OR_COMMENT.test(l)) continue
    if (!/^\s/.test(l)) {
      end = j
      break
    }
  }
  while (end > topLine + 1 && YAML_BLANK_OR_COMMENT.test(lines[end - 1]!)) end--
  if (rest === '{}') return { state: 'empty_flow', topLine, end: topLine + 1, indent: '  ', children: [] }
  let indent: string | undefined
  for (let j = topLine + 1; j < end; j++) {
    if (!YAML_BLANK_OR_COMMENT.test(lines[j]!)) {
      indent = /^\s*/.exec(lines[j]!)![0]
      break
    }
  }
  const ind = indent ?? '  '
  const starts: Array<{ name: string; start: number }> = []
  for (let j = topLine + 1; j < end; j++) {
    const l = lines[j]!
    if (YAML_BLANK_OR_COMMENT.test(l)) continue
    const lead = /^\s*/.exec(l)![0]
    if (lead.length < ind.length) return blocked('shape')
    if (lead !== ind) continue
    const m = /^\s*(?:"([^"]+)"|'([^']+)'|([^\s:#'"-][^:#]*?))\s*:(?:\s|$)/.exec(l)
    if (m) starts.push({ name: (m[1] ?? m[2] ?? m[3])!.trim(), start: j })
  }
  const children = starts.map((c, k) => {
    let e = starts[k + 1]?.start ?? end
    while (e > c.start + 1 && YAML_BLANK_OR_COMMENT.test(lines[e - 1]!)) e--
    return { name: c.name, start: c.start, end: e }
  })
  return { state: 'block', topLine, end, indent: ind, children }
}

/** Adds or replaces the `acira` child under `top`. `entry` lines are relative to indent 0. */
export function upsertYamlEntry(raw: string | undefined, top: string, entry: string[]): { text: string } | { blocked: string } {
  if (raw === undefined || raw.trim() === '') return { text: `${top}:\n${entry.map((l) => `  ${l}`).join('\n')}\n` }
  const { lines, eol } = yamlSplit(raw)
  const loc = locateYaml(lines, top)
  if (loc.state === 'blocked') return { blocked: YAML_UNSAFE }
  if (loc.state === 'absent') {
    const add = [...(lines.length > 0 && lines[lines.length - 1]!.trim() !== '' ? [''] : []), `${top}:`, ...entry.map((l) => `  ${l}`)]
    return { text: `${[...lines, ...add].join(eol)}${eol}` }
  }
  if (loc.state === 'empty_flow') {
    lines.splice(loc.topLine, 1, `${top}:`, ...entry.map((l) => `  ${l}`))
    return { text: `${lines.join(eol)}${eol}` }
  }
  const indented = entry.map((l) => `${loc.indent}${l}`)
  const existing = loc.children.find((c) => c.name === ENTRY_NAME)
  if (existing) lines.splice(existing.start, existing.end - existing.start, ...indented)
  else lines.splice(loc.end, 0, ...indented)
  return { text: `${lines.join(eol)}${eol}` }
}

/** Removes the `acira` child. An emptied block becomes `top: {}` (a bare `top:` would read as null). */
export function removeYamlEntry(raw: string, top: string): { text: string; removed: boolean; blocked?: string } {
  const { lines, eol } = yamlSplit(raw)
  const loc = locateYaml(lines, top)
  if (loc.state === 'blocked') return { text: raw, removed: false, blocked: YAML_UNSAFE }
  const existing = loc.state === 'block' ? loc.children.find((c) => c.name === ENTRY_NAME) : undefined
  if (!existing) return { text: raw, removed: false }
  lines.splice(existing.start, existing.end - existing.start)
  if (loc.children.length === 1) {
    // nothing else left in the block (comments inside it stay below the emptied header)
    lines[loc.topLine] = `${top}: {}`
  }
  return { text: `${lines.join(eol)}${eol}`, removed: true }
}

function yamlScalar(v: string): string {
  const t = v.trim()
  if (t.startsWith('"')) {
    const m = /^"((?:[^"\\]|\\.)*)"/.exec(t)
    if (m) {
      try {
        return JSON.parse(`"${m[1]}"`) as string
      } catch {
        return m[1]!
      }
    }
  }
  if (t.startsWith("'")) {
    const m = /^'((?:[^']|'')*)'/.exec(t)
    if (m) return m[1]!.replace(/''/g, "'")
  }
  return t.replace(/(^|\s)#.*$/, '').trim()
}

export interface YamlEntryFields {
  url?: string
  token?: string
  command?: string
  args: string[]
}

/** Reads the `acira` child's fields (the few Acira needs for the scan and the address update). Undefined when there is none. */
export function readYamlEntry(raw: string, top: string): YamlEntryFields | undefined {
  const { lines } = yamlSplit(raw)
  const loc = locateYaml(lines, top)
  if (loc.state !== 'block') return undefined
  const child = loc.children.find((c) => c.name === ENTRY_NAME)
  if (!child) return undefined
  const body = lines.slice(child.start + 1, child.end)
  const out: YamlEntryFields = { args: [] }
  for (let i = 0; i < body.length; i++) {
    const l = body[i]!
    let m = /^\s*url\s*:\s*(.+)$/.exec(l)
    if (m) out.url = yamlScalar(m[1]!)
    m = /^\s*Authorization\s*:\s*(.+)$/.exec(l)
    if (m) out.token = /^Bearer\s+(.+)$/.exec(yamlScalar(m[1]!))?.[1]
    m = /^\s*(?:cmd|command)\s*:\s*(.+)$/.exec(l)
    if (m) out.command = yamlScalar(m[1]!)
    m = /^\s*args\s*:\s*\[(.*)\]\s*$/.exec(l)
    if (m) {
      try {
        out.args = (JSON.parse(`[${m[1]}]`) as unknown[]).map(String)
      } catch {
        /* leave empty */
      }
    } else if (/^\s*args\s*:\s*$/.test(l)) {
      for (let k = i + 1; k < body.length; k++) {
        const li = /^\s*-\s+(.+)$/.exec(body[k]!)
        if (!li) break
        out.args.push(yamlScalar(li[1]!))
        i = k
      }
    }
  }
  return out
}

export async function planConnect(id: HarnessId, ctx: PathContext = defaultPathContext(), url = 'http://127.0.0.1:<port>/mcp'): Promise<ConnectPlan> {
  const def = HARNESS_DEFS[id]
  const file = def.file(ctx)
  const raw = await readText(file)
  const base: ConnectPlan = {
    harness: id,
    name: def.name,
    file,
    fileExists: raw !== undefined,
    format: def.format,
    entryText: '',
    existingEntry: false,
    rewritesFormatting: false,
    restartHint: def.restartHint,
    disclosure: def.kind === 'bridge' ? BRIDGE_DISCLOSURE : TOKEN_DISCLOSURE,
    kind: def.kind,
    keepsAddressCurrent: def.kind === 'http',
    ...(def.note ? { note: def.note } : {}),
  }
  if (def.format === 'toml') {
    base.entryText = tomlEntry(url, TOKEN_PLACEHOLDER)
    if (raw !== undefined) {
      base.existingEntry = readTomlEntry(raw) !== undefined
      if (tomlHasInlineMcpServers(raw)) base.blocked = 'This config declares mcp_servers inline; add the entry by hand with the snippet.'
      else base.rewritesFormatting = false // surgical: the rest of the file is untouched
    }
    return base
  }
  if (def.format === 'yaml') {
    const text = yamlText(def, ctx, url, TOKEN_PLACEHOLDER)
    if (!text) {
      base.entryText = '(the Acira bridge program was not found)'
      base.blocked = 'Acira could not find its bridge program, so it cannot connect this agent. Reinstall Acira, or use the .mcpb bundle.'
      return base
    }
    base.entryText = text
    if (raw === undefined) {
      if (def.requireFile) base.blocked = def.requireFile
      return base
    }
    base.existingEntry = readYamlEntry(raw, def.yaml!.top) !== undefined
    const probe = upsertYamlEntry(raw, def.yaml!.top, def.yaml!.entry(ctx, url, TOKEN_PLACEHOLDER)!)
    if ('blocked' in probe) base.blocked = probe.blocked
    return base
  }
  let doc: Record<string, unknown> | undefined
  if (raw !== undefined) {
    try {
      const parsed = parseJsonConfig(raw)
      doc = parsed.doc
      base.rewritesFormatting = parsed.hadComments
    } catch {
      base.blocked = def.commented
        ? 'This config file uses syntax Acira cannot rewrite safely (JSON5 or an unusual format), so it will not touch it. Add the entry by hand with the snippet.'
        : 'This config file is not valid JSON, so Acira will not touch it. Add the entry by hand with the snippet.'
    }
  }
  const found = doc ? findEntry(def, doc) : undefined
  const kp = found?.keyPath ?? keyPathFor(def, doc)
  const entry = entryFor(def, ctx, url, TOKEN_PLACEHOLDER, kp)
  if (!entry) {
    base.entryText = '(the Acira bridge program was not found)'
    base.blocked = 'Acira could not find its bridge program, so it cannot connect this agent. Reinstall Acira, or use the .mcpb bundle.'
    return base
  }
  base.entryText = JSON.stringify(nested(kp, { [ENTRY_NAME]: entry }), null, 2)
  base.existingEntry = !!found
  return base
}

// ---------------------------------------------------------------------------------------------------------------
// Apply / remove (atomic + backup)
// ---------------------------------------------------------------------------------------------------------------

export interface ApplyResult {
  file: string
  backup?: string
  created: boolean
}

export async function atomicWrite(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.acira-tmp-${randomBytes(4).toString('hex')}`
  try {
    await fs.writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 })
    await fs.rename(tmp, file)
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
    throw e
  }
}

export async function backup(file: string, now: number): Promise<string | undefined> {
  try {
    const dir = path.dirname(file)
    const base = path.basename(file)
    const dest = path.join(dir, `${base}.acira-backup-${now}`)
    await fs.copyFile(file, dest)
    // keep the three newest backups
    const all = (await fs.readdir(dir)).filter((f) => f.startsWith(`${base}.acira-backup-`)).sort()
    for (const old of all.slice(0, Math.max(0, all.length - 3))) await fs.rm(path.join(dir, old), { force: true })
    return dest
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
}

export async function applyConnect(
  id: HarnessId,
  input: { url: string; token: string },
  ctx: PathContext = defaultPathContext(),
  now: () => number = Date.now,
): Promise<ApplyResult> {
  const def = HARNESS_DEFS[id]
  const file = def.file(ctx)
  const raw = await readText(file)
  if (raw === undefined && def.requireFile) throw new Error(def.requireFile)
  let next: string
  if (def.format === 'toml') {
    if (raw !== undefined && tomlHasInlineMcpServers(raw)) throw new Error('This config declares mcp_servers inline; add the entry by hand.')
    const stripped = raw !== undefined ? removeTomlEntry(raw).text : ''
    next = `${stripped}${stripped && !stripped.endsWith('\n\n') ? '\n' : ''}${tomlEntry(input.url, input.token)}`
  } else if (def.format === 'yaml') {
    const lines = def.yaml!.entry(ctx, input.url, input.token)
    if (!lines) throw new Error('The Acira bridge program was not found.')
    const r = upsertYamlEntry(raw, def.yaml!.top, lines)
    if ('blocked' in r) throw new Error(r.blocked)
    next = r.text
  } else {
    const parsed = parseJsonConfig(raw)
    const found = findEntry(def, parsed.doc)
    const kp = found?.keyPath ?? keyPathFor(def, parsed.doc)
    const entry = entryFor(def, ctx, input.url, input.token, kp)
    if (!entry) throw new Error('The Acira bridge program was not found.')
    ensurePath(parsed.doc, kp)[ENTRY_NAME] = entry
    next = `${JSON.stringify(parsed.doc, null, 2)}\n`
  }
  const bak = raw !== undefined ? await backup(file, now()) : undefined
  await atomicWrite(file, next)
  return { file, backup: bak, created: raw === undefined }
}

export async function disconnect(id: HarnessId, ctx: PathContext = defaultPathContext(), now: () => number = Date.now): Promise<{ file: string; removed: boolean; backup?: string }> {
  const def = HARNESS_DEFS[id]
  const file = def.file(ctx)
  const raw = await readText(file)
  if (raw === undefined) return { file, removed: false }
  let next: string
  if (def.format === 'toml') {
    const r = removeTomlEntry(raw)
    if (!r.removed) return { file, removed: false }
    next = r.text
  } else if (def.format === 'yaml') {
    const r = removeYamlEntry(raw, def.yaml!.top)
    if (r.blocked) throw new Error(r.blocked)
    if (!r.removed) return { file, removed: false }
    next = r.text
  } else {
    const parsed = parseJsonConfig(raw)
    const found = findEntry(def, parsed.doc)
    if (!found) return { file, removed: false }
    delete found.servers[ENTRY_NAME]
    next = `${JSON.stringify(parsed.doc, null, 2)}\n`
  }
  const bak = await backup(file, now())
  await atomicWrite(file, next)
  return { file, removed: true, backup: bak }
}

/**
 * The endpoint came up on another port: point an entry that Acira wrote at the new address. Only an http entry whose token still authenticates
 * is touched, only its address changes, and a backup is made first. The caller does this only for configs the person connected (consent given
 * at Connect, see ADDRESS_CONSENT). Returns whether the file changed.
 */
export async function retargetAddress(
  id: HarnessId,
  newUrl: string,
  tokenOk: (token: string) => boolean,
  ctx: PathContext = defaultPathContext(),
  now: () => number = Date.now,
): Promise<{ file: string; changed: boolean; backup?: string }> {
  const def = HARNESS_DEFS[id]
  const file = def.file(ctx)
  const none = { file, changed: false }
  if (def.kind !== 'http') return none
  const raw = await readText(file)
  if (raw === undefined) return none
  let next: string
  if (def.format === 'toml') {
    const e = readTomlEntry(raw)
    if (!e || !e.token || !tokenOk(e.token) || e.url === newUrl) return none
    const stripped = removeTomlEntry(raw).text
    next = `${stripped}${stripped && !stripped.endsWith('\n\n') ? '\n' : ''}${tomlEntry(newUrl, e.token)}`
  } else if (def.format === 'yaml') {
    const e = readYamlEntry(raw, def.yaml!.top)
    if (!e || !e.token || !tokenOk(e.token) || e.url === newUrl) return none
    const lines = def.yaml!.entry(ctx, newUrl, e.token)
    if (!lines) return none
    const r = upsertYamlEntry(raw, def.yaml!.top, lines)
    if ('blocked' in r) return none
    next = r.text
  } else {
    let parsed: ParsedJson
    try {
      parsed = parseJsonConfig(raw)
    } catch {
      return none
    }
    const found = findEntry(def, parsed.doc)
    const entry = found?.entry as Record<string, any> | undefined
    if (!entry || typeof entry !== 'object') return none
    const auth = entry.headers?.Authorization
    const token = typeof auth === 'string' ? /^Bearer\s+(.+)$/.exec(auth)?.[1] : undefined
    if (!token || !tokenOk(token) || entry[def.urlKey] === newUrl) return none
    entry[def.urlKey] = newUrl
    next = `${JSON.stringify(parsed.doc, null, 2)}\n`
  }
  const bak = await backup(file, now())
  await atomicWrite(file, next)
  return { file, changed: true, backup: bak }
}

// ---------------------------------------------------------------------------------------------------------------
// Rescan (every 5 s from the panel): is the entry there, pointing at this server, with a token that still works?
// ---------------------------------------------------------------------------------------------------------------

export type ConnectionState = 'not_found' | 'not_connected' | 'connected' | 'stale'

export interface ConnectionScan {
  harness: HarnessId
  name: string
  file: string
  /** The agent's config dir/file exists, i.e. the agent looks installed. */
  detected: boolean
  state: ConnectionState
  kind: 'http' | 'bridge'
}

export async function scanConnection(
  id: HarnessId,
  opts: { url?: string; tokenOk: (token: string) => boolean; /** bridge clients: does the discovery file hold a working token for this client name? */ bridgeOk?: (client: string) => boolean },
  ctx: PathContext = defaultPathContext(),
): Promise<ConnectionScan> {
  const def = HARNESS_DEFS[id]
  const file = def.file(ctx)
  const out: ConnectionScan = { harness: id, name: def.name, file, detected: false, state: 'not_found', kind: def.kind }
  let raw: string | undefined
  try {
    raw = await readText(file)
  } catch {
    return out
  }
  if (raw === undefined) {
    // No config file yet: the agent counts as detected when its install footprint exists.
    for (const p of installPaths(id, ctx)) {
      try {
        await fs.access(p)
        out.detected = true
        out.state = 'not_connected'
        break
      } catch {
        /* keep looking */
      }
    }
    return out
  }
  out.detected = true
  out.state = 'not_connected'
  let entryUrl: string | undefined
  let entryToken: string | undefined
  // The entry launches the bridge; it is current when it names the same bridge program and the discovery file holds this client's token.
  const bridgeState = (command: unknown, args: unknown): ConnectionState => {
    const want = ctx.bridge ? [ctx.bridge.command, ...ctx.bridge.args] : undefined
    const have = [command, ...(Array.isArray(args) ? args : [])]
    const sameBridge = !want || want.every((w, i) => have[i] === w)
    return sameBridge && (opts.bridgeOk?.(def.name) ?? false) ? 'connected' : 'stale'
  }
  if (def.format === 'toml') {
    const e = readTomlEntry(raw)
    if (!e) return out
    entryUrl = e.url
    entryToken = e.token
  } else if (def.format === 'yaml') {
    const e = readYamlEntry(raw, def.yaml!.top)
    if (!e) return out
    if (def.kind === 'bridge') {
      out.state = bridgeState(e.command, e.args)
      return out
    }
    entryUrl = e.url
    entryToken = e.token
  } else {
    let doc: Record<string, unknown>
    try {
      doc = parseJsonConfig(raw).doc
    } catch {
      return out
    }
    const entry = findEntry(def, doc)?.entry as Record<string, any> | undefined
    if (!entry || typeof entry !== 'object') return out
    if (def.kind === 'bridge') {
      out.state = bridgeState(entry.command, entry.args)
      return out
    }
    entryUrl = typeof entry[def.urlKey] === 'string' ? entry[def.urlKey] : undefined
    const auth = entry.headers?.Authorization
    entryToken = typeof auth === 'string' ? /^Bearer\s+(.+)$/.exec(auth)?.[1] : undefined
  }
  const urlMatches = !opts.url || entryUrl === opts.url
  const tokenWorks = !!entryToken && opts.tokenOk(entryToken)
  out.state = urlMatches && tokenWorks ? 'connected' : 'stale'
  return out
}
