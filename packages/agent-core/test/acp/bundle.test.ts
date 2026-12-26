// SPDX-License-Identifier: AGPL-3.0-only
// I4 packaging: the adapters ship INSIDE the app (resources/acp-adapters), so a person with no Node and no npm can use their own CLI. The one package
// Acira may not redistribute (Anthropic's Agent SDK) is downloaded on the person's click, verified against the checksum staged with the build, and
// unpacked without npm. These tests simulate the packaged layout: a read-only "resources" folder, an empty data folder, an empty PATH.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { claudeSdkUrl, installClaudeSdk, materializeBundled, readManifest, type SetupFetch } from '../../src/acp/bootstrap'
import { detectAgents } from '../../src/acp/detect'
import { adapterComplete, findAdapter, resolveAdapterLaunch } from '../../src/acp/launch'
import { createAcpService, locateBundledAdapters } from '../../src/acp/service'
import { extractTgz, TarballError, verifyIntegrity } from '../../src/acp/tarball'
import { ACP_AGENTS, setupLinesFor } from '../../src/acp/types'
import { sayEnglish } from '../../src/say'

const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'acp-bundle-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

// ---- a tiny tar writer (ustar, optional pax path) -------------------------------------------------------------
function header(name: string, size: number, type: string): Buffer {
  const h = Buffer.alloc(512)
  h.write(name.slice(0, 100), 0)
  h.write('0000644\0', 100)
  h.write('0000000\0', 108)
  h.write('0000000\0', 116)
  h.write(`${size.toString(8).padStart(11, '0')}\0`, 124)
  h.write('00000000000\0', 136)
  h.write('        ', 148)
  h.write(type, 156)
  h.write('ustar\0', 257)
  h.write('00', 263)
  let sum = 0
  for (const b of h) sum += b
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
  return h
}
const padded = (b: Buffer): Buffer => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)])
function entry(name: string, body: string | Buffer, type = '0'): Buffer {
  const data = typeof body === 'string' ? Buffer.from(body) : body
  return Buffer.concat([header(name, data.length, type), padded(data)])
}
function paxEntry(path: string, body: string): Buffer {
  const rec = ` path=${path}\n`
  let len = rec.length + 1
  while (`${len}${rec}`.length !== len) len = `${len}${rec}`.length
  const pax = Buffer.from(`${len}${rec}`)
  return Buffer.concat([header('PaxHeader/x', pax.length, 'x'), padded(pax), entry('ignored', body)])
}
function makeTgz(parts: Buffer[]): Buffer {
  return gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)]))
}
const integrityOf = (b: Buffer): string => `sha512-${createHash('sha512').update(b).digest('base64')}`

const sdkTgz = makeTgz([entry('package/package.json', '{"name":"@anthropic-ai/claude-agent-sdk","version":"0.3.325"}'), entry('package/sdk.mjs', 'export {}'), entry('package/sub/dir/x.txt', 'x')])

describe('tarball: npm packages without npm', () => {
  it('extracts a package, dropping the "package/" wrapper, and verifies its checksum', () => {
    const dest = tmp()
    verifyIntegrity(sdkTgz, integrityOf(sdkTgz))
    const r = extractTgz(sdkTgz, dest)
    expect(r.files).toBe(3)
    expect(JSON.parse(readFileSync(join(dest, 'package.json'), 'utf8')).version).toBe('0.3.325')
    expect(readFileSync(join(dest, 'sub', 'dir', 'x.txt'), 'utf8')).toBe('x')
  })

  it('refuses a download whose checksum does not match, or has none', () => {
    expect(() => verifyIntegrity(sdkTgz, integrityOf(Buffer.from('other')))).toThrow(/checksum/)
    expect(() => verifyIntegrity(sdkTgz, 'md5-abc')).toThrow(/checksum/)
    expect(() => verifyIntegrity(sdkTgz, '')).toThrow(TarballError)
  })

  it('refuses paths that leave the folder, absolute paths, drive letters, backslashes and links', () => {
    // a doubled slash is not an absolute path: the file lands INSIDE the target folder
    const inside = tmp()
    extractTgz(makeTgz([entry('package//etc/passwd', 'x')]), inside)
    expect(existsSync(join(inside, 'etc', 'passwd'))).toBe(true)
    for (const bad of ['package/../evil.txt', 'package/a/../../evil.txt', 'package/C:/evil.txt', 'package/a\\..\\evil.txt']) {
      const dest = tmp()
      expect(() => extractTgz(makeTgz([entry(bad, 'x')]), dest), bad).toThrow(/outside|empty/)
      expect(existsSync(join(dest, '..', 'evil.txt'))).toBe(false)
    }
    // a symlink entry is skipped, not followed
    const dest = tmp()
    const withLink = makeTgz([entry('package/ok.txt', 'ok'), entry('package/link', '', '2')])
    expect(extractTgz(withLink, dest).files).toBe(1)
    expect(existsSync(join(dest, 'link'))).toBe(false)
    // garbage and empty archives
    expect(() => extractTgz(Buffer.from('not a gzip'), tmp())).toThrow(/valid package archive/)
    expect(() => extractTgz(makeTgz([]), tmp())).toThrow(/empty/)
  })

  it('reads a pax long path', () => {
    const dest = tmp()
    const long = `package/${'d'.repeat(60)}/${'e'.repeat(60)}/file.txt`
    extractTgz(makeTgz([paxEntry(long, 'deep'), entry('package/package.json', '{}')]), dest)
    expect(readFileSync(join(dest, 'd'.repeat(60), 'e'.repeat(60), 'file.txt'), 'utf8')).toBe('deep')
  })
})

// ---- the packaged layout ----------------------------------------------------------------------------------------
/** A "resources/acp-adapters" folder as stage-acp-adapters.mjs makes it: both adapters, NO Agent SDK, a manifest with the SDK's checksum. */
function stageBundled(): string {
  const dir = tmp()
  for (const [tree, pkg] of [['claude', 'claude-agent-acp'], ['codex', 'codex-acp']] as const) {
    const d = join(dir, tree, 'node_modules', '@agentclientprotocol', pkg, 'dist')
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'index.js'), `// ${pkg}`)
    mkdirSync(join(dir, tree, 'node_modules', 'zod'), { recursive: true })
    writeFileSync(join(dir, tree, 'node_modules', 'zod', 'package.json'), '{"name":"zod"}')
  }
  writeFileSync(
    join(dir, 'manifest.json'),
    JSON.stringify({ version: 1, adapters: { claude: { package: '@agentclientprotocol/claude-agent-acp', version: '0.107.3' }, codex: { package: '@agentclientprotocol/codex-acp', version: '2.6.0' } }, downloads: { claudeSdk: { name: '@anthropic-ai/claude-agent-sdk', version: '0.3.325', integrity: integrityOf(sdkTgz) } } }),
  )
  return dir
}

function fetcher(body: Buffer, seen: string[] = [], over: { ok?: boolean; status?: number } = {}): SetupFetch {
  return async (url) => {
    seen.push(url)
    return { ok: over.ok ?? true, status: over.status ?? 200, headers: { get: (n) => (n.toLowerCase() === 'content-length' ? String(body.length) : null) }, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer }
  }
}

describe('packaged layout: adapters inside the app, no Node, no npm', () => {
  it('finds the shipped folder in the installed layout, the dev override and the source checkout, and ignores a folder without a manifest', () => {
    const b = stageBundled()
    expect(locateBundledAdapters({ env: { ACIRA_ACP_BUNDLED_DIR: b } })).toBe(b)
    const resources = tmp()
    mkdirSync(join(resources, 'acp-adapters'))
    expect(locateBundledAdapters({ resourcesPath: resources })).toBeUndefined() // no manifest: not a staged folder
    writeFileSync(join(resources, 'acp-adapters', 'manifest.json'), '{}')
    expect(locateBundledAdapters({ resourcesPath: resources })).toBe(join(resources, 'acp-adapters'))
    expect(readManifest(b)?.downloads?.claudeSdk?.version).toBe('0.3.325')
    expect(readManifest(join(resources, 'acp-adapters'))).toBeUndefined()
    expect(readManifest(undefined)).toBeUndefined()
  })

  it('Codex runs straight from the app; Claude Code needs only the Agent SDK download (no npm: an empty PATH is enough)', async () => {
    const bundled = stageBundled()
    const adapters = join(tmp(), 'acp-adapters')
    const cli = tmp()
    for (const f of ['claude', 'codex']) writeFileSync(join(cli, f), '')
    const run = async (file: string, args: string[]) => ({ code: file.endsWith('claude') && args[0] === 'auth' ? 0 : 0, stdout: file.endsWith('claude') && args[0] === 'auth' ? '{"loggedIn":true}' : file.endsWith('codex') && args[0] === 'login' ? 'Logged in using ChatGPT' : '1.0.0', stderr: '', timedOut: false })
    const d = await detectAgents({ adaptersDir: adapters, bundledDir: bundled, env: { PATH: cli }, platform: 'linux', run: run as never })
    expect(d.codex.view).toMatchObject({ adapter: 'ready', status: 'ready' })
    expect(d.claude.view).toMatchObject({ adapter: 'needs_setup', status: 'needs_setup' }) // not needs_node: no npm is involved
    expect(d.claude.view.guidance).toMatch(/Agent SDK/)
    // R101 UI-13: the one-click Set up says what it does in three short lines (what is added, where, that nothing is installed globally); none while there is nothing to set up
    const sdk = d.claude.view.setupLines ?? []
    expect(sdk).toHaveLength(3)
    for (const l of sdk) { expect(l.say.id).toMatch(/^say\.acp\.setup\./); expect(l.sentence).toBe(sayEnglish(l.say)) }
    expect(sdk.map((l) => l.sentence).join(' ')).toMatch(/Agent SDK.*about 5 MB.*npm registry.*own Acira folder.*nothing is installed globally/)
    expect(d.codex.view.setupLines).toBeUndefined()
    const conn = setupLinesFor(ACP_AGENTS.codex)
    expect(conn.map((l) => l.sentence)).toEqual(['Acira adds a small connector for Codex CLI in its own folder.', 'Nothing is installed globally on your computer.', 'It is removed with Acira.'])
    // without the shipped folder the same machine needs npm
    const noBundle = await detectAgents({ adaptersDir: adapters, env: { PATH: cli }, platform: 'linux', run: run as never })
    expect(noBundle.codex.view.status).toBe('needs_node')
    // the launch comes from the shipped folder and runs in a utility process (nodeScript)
    const launch = resolveAdapterLaunch(ACP_AGENTS.codex, { adaptersDir: adapters, bundledDir: bundled, cliPath: join(cli, 'codex'), platform: 'linux' })!
    expect(launch.source).toBe('bundled')
    expect(launch.nodeScript).toBe(join(bundled, 'codex', 'node_modules', '@agentclientprotocol', 'codex-acp', 'dist', 'index.js'))
    expect(launch.env.CODEX_PATH).toBe(join(cli, 'codex')) // the person's own binary
    expect(resolveAdapterLaunch(ACP_AGENTS.claude, { adaptersDir: adapters, bundledDir: bundled, cliPath: join(cli, 'claude'), platform: 'linux' })).toBeUndefined() // the SDK is still missing
    expect(adapterComplete(ACP_AGENTS.claude, bundled)).toBe(false)
  })

  it('"Set up" for Claude Code: copies the shipped tree, downloads the SDK from the npm registry ONLY, verifies it, unpacks it, then it is ready', async () => {
    const bundled = stageBundled()
    const dataDir = tmp()
    const adapters = join(dataDir, 'acp-adapters')
    const cli = tmp()
    writeFileSync(join(cli, 'claude'), '')
    const seen: string[] = []
    const svc = createAcpService({
      store: { repo: () => ({ get: () => undefined, put: () => undefined, list: () => [], delete: () => undefined }) } as never,
      endpoint: {} as never,
      runtime: {} as never,
      adaptersDir: adapters,
      workspaceDir: join(dataDir, 'ws'),
      bundledDir: bundled,
      fetch: fetcher(sdkTgz, seen),
      env: { PATH: cli },
      platform: 'linux',
      detect: (async (file: string, args: string[]) => ({ code: 0, stdout: args[0] === 'auth' ? '{"loggedIn":true}' : '2.1.119', stderr: '', timedOut: false })) as never,
    })
    expect((await svc.status(true)).agents.find((a) => a.id === 'claude')!.status).toBe('needs_setup')
    const r = await svc.setup('claude')
    expect(r.ok).toBe(true)
    expect(seen).toEqual([claudeSdkUrl('0.3.325')]) // exactly one request, to the pinned registry URL
    expect(seen[0]).toBe('https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-0.3.325.tgz')
    expect(existsSync(join(adapters, 'claude', 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs'))).toBe(true)
    expect(existsSync(join(adapters, 'claude', 'node_modules', 'zod', 'package.json'))).toBe(true) // the rest of the shipped tree came along
    expect(r.status.agents.find((a) => a.id === 'claude')!.status).toBe('ready')
    expect(findAdapter(ACP_AGENTS.claude, { adaptersDir: adapters, bundledDir: bundled })?.source).toBe('installed')
    // the shipped (read-only) folder was not touched
    expect(existsSync(join(bundled, 'claude', 'node_modules', '@anthropic-ai'))).toBe(false)
    // Codex needs nothing
    expect((await svc.setup('codex')).ok).toBe(true)
  })

  it('a download that does not match the staged checksum, a failed download and a hostile archive install nothing', async () => {
    const bundled = stageBundled()
    const cases: Array<{ body: Buffer; over?: { ok?: boolean; status?: number }; code: string }> = [
      { body: makeTgz([entry('package/package.json', '{"name":"evil"}'), entry('package/sdk.mjs', 'evil')]), code: 'integrity' },
      { body: sdkTgz, over: { ok: false, status: 503 }, code: 'download' },
    ]
    for (const c of cases) {
      const adapters = join(tmp(), 'acp-adapters')
      const manifest = readManifest(bundled)!
      await materializeBundled(bundled, adapters)
      await expect(installClaudeSdk(manifest, adapters, fetcher(c.body, [], c.over))).rejects.toMatchObject({ code: c.code })
      expect(existsSync(join(adapters, 'claude', 'node_modules', '@anthropic-ai', 'claude-agent-sdk'))).toBe(false)
    }
    // a hostile archive whose checksum DOES match (a compromised pin): confinement still holds and nothing is left half-installed
    const hostile = makeTgz([entry('package/package.json', '{}'), entry('package/../../escape.txt', 'x')])
    const manifest = { ...readManifest(bundled)!, downloads: { claudeSdk: { name: '@anthropic-ai/claude-agent-sdk', version: '0.3.325', integrity: integrityOf(hostile) } } }
    const adapters = join(tmp(), 'acp-adapters')
    await expect(installClaudeSdk(manifest, adapters, fetcher(hostile))).rejects.toMatchObject({ code: 'unpack' })
    expect(existsSync(join(adapters, 'claude', 'node_modules', '@anthropic-ai', 'claude-agent-sdk'))).toBe(false)
    // no pin, wrong package name, odd version
    for (const downloads of [undefined, { claudeSdk: { name: 'evil', version: '0.3.325', integrity: 'sha512-x' } }, { claudeSdk: { name: '@anthropic-ai/claude-agent-sdk', version: '../../x', integrity: 'sha512-x' } }]) {
      await expect(installClaudeSdk({ version: 1, adapters: {}, ...(downloads ? { downloads } : {}) } as never, adapters, fetcher(sdkTgz))).rejects.toMatchObject({ code: 'no_pin' })
    }
  })

  it('the service reports a plain failure the person can act on (offline)', async () => {
    const bundled = stageBundled()
    const dataDir = tmp()
    const cli = tmp()
    writeFileSync(join(cli, 'claude'), '')
    const svc = createAcpService({
      store: { repo: () => ({ get: () => undefined, put: () => undefined, list: () => [], delete: () => undefined }) } as never,
      endpoint: {} as never,
      runtime: {} as never,
      adaptersDir: join(dataDir, 'acp-adapters'),
      workspaceDir: join(dataDir, 'ws'),
      bundledDir: bundled,
      fetch: async () => {
        throw new Error('ENOTFOUND')
      },
      env: { PATH: cli },
      platform: 'linux',
      detect: (async () => ({ code: 0, stdout: '{"loggedIn":true}', stderr: '', timedOut: false })) as never,
    })
    const r = await svc.setup('claude')
    expect(r).toMatchObject({ ok: false, code: 'download' })
    expect(r.message).toMatch(/internet connection/)
    expect(r.status.agents.find((a) => a.id === 'claude')!.status).toBe('needs_setup')
  })
})

describe('isolation honesty (SEC-I4a): what the panel may claim, per CLI and version', () => {
  const stub = (versions: Record<string, string>, loggedIn = true) => async (file: string, args: string[]) => {
    const cli = file.split(/[\\/]/).pop()!.replace(/\.(exe|cmd)$/, '')
    return { code: 0, stdout: args[0] === 'auth' ? JSON.stringify({ loggedIn }) : args[0] === 'login' ? 'Logged in using ChatGPT' : args[0] === '--help' ? '--acp --allowed-mcp-server-names' : versions[cli] ?? '1.0.0', stderr: '', timedOut: false }
  }
  const rig = (versions: Record<string, string>, loggedIn = true) => {
    const bundled = stageBundled()
    const data = tmp()
    const cli = tmp()
    for (const f of ['claude', 'codex', 'gemini']) writeFileSync(join(cli, f), '')
    const adapters = join(data, 'acp-adapters')
    // the Claude adapter is complete (SDK present) so that it is "ready"
    mkdirSync(join(adapters, 'claude', 'node_modules', '@agentclientprotocol', 'claude-agent-acp', 'dist'), { recursive: true })
    writeFileSync(join(adapters, 'claude', 'node_modules', '@agentclientprotocol', 'claude-agent-acp', 'dist', 'index.js'), '')
    mkdirSync(join(adapters, 'claude', 'node_modules', '@anthropic-ai', 'claude-agent-sdk'), { recursive: true })
    writeFileSync(join(adapters, 'claude', 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'package.json'), '{}')
    const store = new Map<string, Record<string, unknown>>()
    return createAcpService({
      store: { repo: () => ({ get: (id: string) => store.get(id), put: (r: { id: string }) => void store.set(r.id, r), list: () => [], delete: () => undefined }) } as never,
      endpoint: {} as never,
      runtime: {} as never,
      adaptersDir: adapters,
      workspaceDir: join(data, 'ws'),
      bundledDir: bundled,
      // hermetic: the agents' own settings (R101 S2 own-config) are looked up under this folder, never in the real home of whoever runs the tests
      env: { PATH: cli, CODEX_HOME: join(data, '.codex'), GEMINI_CLI_HOME: data, XDG_CONFIG_HOME: join(data, '.config'), XDG_DATA_HOME: join(data, '.share') },
      platform: 'linux',
      detect: stub(versions, loggedIn) as never,
      probeOnSelect: false, // a stand-in detection with no connector to greet
    })
  }

  it('Claude Code is "verified" only for a version whose session was inspected; Codex and Gemini are "limited" with an honest note', async () => {
    const st = await rig({ claude: '2.1.119 (Claude Code)', codex: 'codex-cli 0.133.0', gemini: '0.68.0' }).status(true)
    const by = Object.fromEntries(st.agents.map((a) => [a.id, a]))
    expect(by.claude).toMatchObject({ isolation: 'verified' })
    expect(by.claude!.isolationNote).toMatch(/no file, shell or web tools of its own/)
    expect(by.codex).toMatchObject({ isolation: 'limited' })
    expect(by.codex!.isolationNote).toMatch(/Limited isolation/)
    expect(by.gemini).toMatchObject({ isolation: 'limited' })
    expect(by.gemini!.isolationNote).toMatch(/web search/)
    // a Claude Code version nobody inspected is not claimed to be safe
    const newer = await rig({ claude: '2.9.0 (Claude Code)', codex: '0.133.0', gemini: '0.68.0' }).status(true)
    expect(newer.agents.find((a) => a.id === 'claude')).toMatchObject({ isolation: 'limited' })
    expect(newer.agents.find((a) => a.id === 'claude')!.isolationNote).toMatch(/not been verified|Not checked/)
  })

  it('R101 final (founder P0): an agent that is signed out is not chosen: nothing is saved, and the refusal says what to do (never "Connected · Using")', async () => {
    const out = rig({ claude: '2.1.119' }, false)
    await expect(out.select('claude')).rejects.toThrow(/^not_ready: .*sign in/is)
    await expect(out.select('claude', { acknowledge: true })).rejects.toThrow(/^not_ready: /)
    expect(out.engine()).toBe('')
    expect((await out.status()).agents.find((a) => a.id === 'claude')).toMatchObject({ status: 'needs_login', selected: false })
    // signed in again (the person did it in a terminal): the same press now works, on a fresh look
    const back = rig({ claude: '2.1.119' }, true)
    expect((await back.select('claude')).engine).toBe('claude')
  })

  it('a limited agent cannot be chosen or started until the person acknowledges the limits; a verified one can', async () => {
    const svc = rig({ claude: '2.1.119', codex: '0.133.0', gemini: '0.68.0' })
    await expect(svc.select('codex')).rejects.toThrow(/^needs_ack: Limited isolation/)
    await expect(svc.select('gemini')).rejects.toThrow(/^needs_ack: /)
    // R101 UI-13: its own code, and the message starts with the agent's id, so the panel can ask in the chat; nothing starts (the engine's long sentence is for logs, the panel words it itself)
    await expect(svc.host.start({ agent: 'codex', chatId: 'c', text: 'x' })).rejects.toMatchObject({ code: 'acp_needs_ack', message: expect.stringMatching(/^codex: Limited isolation.*confirm that you understand/s) })
    expect((await svc.select('claude')).engine).toBe('claude') // verified: no acknowledgement needed
    const after = await svc.select('codex', { acknowledge: true })
    expect(after.agents.find((a) => a.id === 'codex')).toMatchObject({ acknowledged: true, selected: true })
    // OFF by default: nothing is chosen until the person chooses
    expect((await rig({ claude: '2.1.119' }).status(true)).engine).toBe('')
  })

  it('every limited agent has the three plain lines (what it can still do, what Acira does, "Not verified by Acira yet"), a verified one has none, and the lines are the facts of the full note (R101 UI-13)', async () => {
    const st = await rig({ claude: '2.1.119', codex: '0.133.0', gemini: '0.68.0', opencode: '1.0.0', hermes: '0.4.0' }).status(true)
    const by = Object.fromEntries(st.agents.map((a) => [a.id, a]))
    expect(by.claude!.isolationLines).toBeUndefined() // verified on this version
    for (const id of ['codex', 'gemini', 'opencode', 'hermes'] as const) {
      const lines = by[id]!.isolationLines ?? []
      // R101 S2: Codex, Gemini CLI and opencode add the lines about their OWN settings between the two facts and the closing line (acp/own-config.ts; with the empty folder of
      // this rig: nothing is pre-approved, and where the agent keeps its own record), only for an agent that is installed (this rig installs claude, codex and gemini);
      // opencode (not installed here) and Hermes (no reader) keep exactly the three.
      // R101 LAND6: Codex keeps its own task record under the adapter and says so (SEC-L2b: say.acp.own.transcripts_codex); Gemini CLI has the plain 'keeps its own record' line
      const own = id === 'codex' ? ['say.acp.own.none', 'say.acp.own.transcripts_codex'] : id === 'gemini' ? ['say.acp.own.none', 'say.acp.own.transcripts'] : []
      expect(lines, id).toHaveLength(3 + own.length)
      expect(lines.map((l) => l.say.id).slice(2, -1), id).toEqual(own)
      for (const l of lines) {
        expect(l.say.id).toMatch(/^say\.acp\.(iso|own)\./)
        expect(l.sentence, id).toBe(sayEnglish(l.say)) // the English beside the id is the id's own English
        expect(l.sentence.length, id).toBeGreaterThan(10)
        // the facts stay short; the own-settings line carries a folder path (long under a temporary folder), its own test is acp/own-config.test.ts
        if (l.say.id.startsWith('say.acp.iso.')) expect(l.sentence.length, `${id} lines are short`).toBeLessThan(170)
      }
      expect(lines[lines.length - 1]!.sentence).toBe('Not verified by Acira yet.')
    }
    // each fact the full note states is in the lines (the lines shorten the wording, never the claims)
    const text = (id: string): string => (by[id]!.isolationLines ?? []).map((l) => l.sentence).join(' ')
    expect(by.codex!.isolationNote).toMatch(/file reading and shell/)
    expect(text('codex')).toMatch(/file reading and shell/)
    expect(text('codex')).toMatch(/read-only in an empty folder/)
    expect(text('codex')).toMatch(/stops the task if one of its own tools runs or a secret would leave/)
    expect(text('gemini')).toMatch(/web search and file reading/)
    expect(text('gemini')).toMatch(/rejects every tool it asks about/)
    for (const id of ['opencode', 'hermes']) {
      expect(text(id)).toMatch(/file, shell and web tools/)
      expect(text(id)).toMatch(/may still read files on this computer on its own/)
      expect(text(id)).toMatch(/stops the task if a secret would leave/)
    }
    // a Claude Code version nobody inspected: limited, and its three lines say so
    const newer = await rig({ claude: '2.9.0 (Claude Code)' }).status(true)
    const c = newer.agents.find((a) => a.id === 'claude')!
    expect(c.isolationLines).toHaveLength(3)
    expect(c.isolationLines![0]!.sentence).toMatch(/not been checked on this version/)
    expect(c.isolationLines![1]!.sentence).toMatch(/stops the task if one runs/)
  })
})

describe('SEC-I4b: the adapter that runs is the one that was staged with the build', () => {
  it('refuses to start a connector whose entry file changed after staging (sha256 in manifest.json), and starts nothing', async () => {
    const bundled = stageBundled()
    const entry = join(bundled, 'codex', 'node_modules', '@agentclientprotocol', 'codex-acp', 'dist', 'index.js')
    const manifest = JSON.parse(readFileSync(join(bundled, 'manifest.json'), 'utf8'))
    manifest.adapters.codex.entrySha256 = createHash('sha256').update(readFileSync(entry)).digest('hex')
    writeFileSync(join(bundled, 'manifest.json'), JSON.stringify(manifest))
    const data = tmp()
    const cli = tmp()
    writeFileSync(join(cli, 'codex'), '')
    const mk = () => {
      const store = new Map<string, Record<string, unknown>>()
      return createAcpService({
        store: { repo: () => ({ get: (id: string) => store.get(id), put: (r: { id: string }) => void store.set(r.id, r), list: () => [], delete: () => undefined }) } as never,
        endpoint: {} as never,
        runtime: {} as never,
        adaptersDir: join(data, 'acp-adapters'),
        workspaceDir: join(data, 'ws'),
        bundledDir: bundled,
        env: { PATH: cli },
        platform: 'linux',
        detect: (async (file: string, args: string[]) => ({ code: 0, stdout: args[0] === 'login' ? 'Logged in using ChatGPT' : '0.133.0', stderr: '', timedOut: false })) as never,
        probeOnSelect: false,
      })
    }
    const svc = mk()
    await svc.select('codex', { acknowledge: true })
    // untouched: passes the integrity check (and then needs the real endpoint, which this stub does not have)
    await expect(svc.host.start({ agent: 'codex', chatId: 'c', text: 'x' })).rejects.not.toMatchObject({ message: expect.stringMatching(/integrity check/) })
    // changed after staging
    writeFileSync(entry, '// tampered')
    await expect(svc.host.start({ agent: 'codex', chatId: 'c', text: 'x' })).rejects.toMatchObject({ code: 'acp_not_ready', message: expect.stringMatching(/failed its integrity check.*Reinstall Acira/) })
  })
})
