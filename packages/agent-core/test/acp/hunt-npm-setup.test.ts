// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW (agent review, 17 Dec): when a coding agent's connector cannot be fetched through npm (a source checkout, or a machine without the shipped folder), the
// panel's "Set up" said "Check your internet connection and try again." for EVERY failure: a missing package, a folder that cannot be written, a full disk, a program that
// would not start. The real reason is said now, in the app's own plain words, from a fixed list: never npm's own text (it holds folders and proxy addresses with passwords).
//
// Only stand-ins run here: a tiny `npm` shell script in a temp folder (never the person's npm, never the network). The seam `npmPath` names it, so this machine's own
// npm in /usr/local/bin can never be found by the fallback folders. POSIX only (the script is a shell script).
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAcpService } from '../../src/acp/service'

const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'acp-npm-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** A stand-in `npm`: prints `stderr` on its error stream and ends with `exit`; `sleep` makes it hang instead (the timeout). `executable: false` leaves the file unstartable. */
function fakeNpm(o: { stderr?: string; exit?: number; sleep?: number; executable?: boolean }): { dir: string; file: string } {
  const dir = tmp()
  const file = join(dir, 'npm')
  const lines = ['#!/bin/sh']
  if (o.stderr) lines.push(`cat >&2 <<'EOF'\n${o.stderr}\nEOF`)
  if (o.sleep) lines.push(`exec sleep ${o.sleep}`)
  lines.push(`exit ${o.exit ?? 0}`)
  writeFileSync(file, `${lines.join('\n')}\n`)
  chmodSync(file, o.executable === false ? 0o644 : 0o755)
  return { dir, file }
}

function rig(opts: { npm?: string; setupTimeoutMs?: number; log?: Array<[string, Record<string, unknown>]> }) {
  const data = tmp()
  const cli = tmp()
  writeFileSync(join(cli, 'codex'), '')
  const svc = createAcpService({
    store: { repo: () => ({ get: () => undefined, put: () => undefined, list: () => [], delete: () => undefined }) } as never,
    endpoint: {} as never,
    runtime: {} as never,
    adaptersDir: join(data, 'acp-adapters'),
    workspaceDir: join(data, 'ws'),
    env: { PATH: `${cli}:/usr/bin:/bin`, HOME: data }, // (the stand-in npm is a shell script: it needs cat and sleep)
    platform: 'linux',
    npmPath: () => opts.npm,
    ...(opts.setupTimeoutMs ? { setupTimeoutMs: opts.setupTimeoutMs } : {}),
    ...(opts.log ? { log: ((level: string, msg: string, meta?: Record<string, unknown>) => { opts.log!.push([`${level} ${msg}`, meta ?? {}]) }) as never } : {}),
    detect: (async () => ({ code: 0, stdout: 'codex-cli 0.9.0', stderr: '', timedOut: false })) as never,
  })
  return svc
}

const STACK_NPM_404 = [
  'npm error code E404',
  'npm error 404 Not Found - GET https://registry.npmjs.org/@agentclientprotocol%2fcodex-acp - Not found',
  "npm error 404  '@agentclientprotocol/codex-acp@0.9.9' is not in this registry.",
  "npm error 404 The requested resource '@agentclientprotocol/codex-acp@0.9.9' could not be found or you do not have permission to access it.",
].join('\n')

const NOT_THE_CONNECTION = /internet connection/i

describe.skipIf(process.platform === 'win32')('the connector set-up through npm says the real reason', () => {
  it('offline: the registry cannot be reached, and that is the one case that mentions the internet connection', async () => {
    const { file } = fakeNpm({ exit: 1, stderr: ['npm error code ENOTFOUND', 'npm error syscall getaddrinfo', 'npm error errno ENOTFOUND', 'npm error network request to https://registry.npmjs.org/@agentclientprotocol%2fcodex-acp failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org', 'npm error network This is a problem related to network connectivity.'].join('\n') })
    const r = await rig({ npm: file }).setup('codex')
    expect(r).toMatchObject({ ok: false, code: 'offline' })
    expect(r.message).toMatch(/could not be reached/)
    expect(r.message).toMatch(NOT_THE_CONNECTION)
    expect(r.message).not.toMatch(/registry\.npmjs\.org|getaddrinfo|ENOTFOUND/) // never npm's own words
  })

  it('a registry that answers 404 (the pinned version is not published): says the connector was not found, not the connection', async () => {
    const { file } = fakeNpm({ exit: 1, stderr: STACK_NPM_404 })
    const r = await rig({ npm: file }).setup('codex')
    expect(r).toMatchObject({ ok: false, code: 'not_found' })
    expect(r.message).toMatch(/not found on the npm registry/)
    expect(r.message).not.toMatch(NOT_THE_CONNECTION)
    expect(r.message).not.toMatch(/E404|0\.9\.9/)
  })

  it('a permission error (its own folder cannot be written): says so, and that the account must be allowed to write there', async () => {
    const { file } = fakeNpm({ exit: 243, stderr: ['npm error code EACCES', 'npm error syscall mkdir', 'npm error path /Users/someone/Library/Application Support/Acira/acp-adapters/codex', 'npm error errno -13', "npm error Error: EACCES: permission denied, mkdir '/Users/someone/Library/Application Support/Acira/acp-adapters/codex'"].join('\n') })
    const r = await rig({ npm: file }).setup('codex')
    expect(r).toMatchObject({ ok: false, code: 'permission' })
    expect(r.message).toMatch(/not allowed to write/)
    expect(r.message).not.toMatch(NOT_THE_CONNECTION)
    expect(r.message).not.toMatch(/someone|Library|EACCES|errno/) // no folder of the person's in a sentence that may be copied into a report
  })

  it('a full disk says so', async () => {
    const { file } = fakeNpm({ exit: 228, stderr: 'npm error code ENOSPC\nnpm error syscall write\nnpm error errno -28\nnpm error nospc ENOSPC: no space left on device, write' })
    const r = await rig({ npm: file }).setup('codex')
    expect(r).toMatchObject({ ok: false, code: 'disk_full' })
    expect(r.message).toMatch(/free space/)
    expect(r.message).not.toMatch(NOT_THE_CONNECTION)
  })

  it('a secure-connection error (a proxy, a wrong date on this computer) says that, not "check your connection"', async () => {
    const { file } = fakeNpm({ exit: 1, stderr: 'npm error code CERT_HAS_EXPIRED\nnpm error errno CERT_HAS_EXPIRED\nnpm error request to https://registry.npmjs.org/x failed, reason: certificate has expired' })
    const r = await rig({ npm: file }).setup('codex')
    expect(r).toMatchObject({ ok: false, code: 'tls' })
    expect(r.message).toMatch(/secure connection/)
    expect(r.message).toMatch(/date/)
  })

  it('npm missing: nothing on the PATH to run says npm was not found (as before), and offers nodejs.org', async () => {
    const r = await rig({ npm: undefined }).setup('codex')
    expect(r).toMatchObject({ ok: false, code: 'needs_node' })
    expect(r.message).toBe('Node.js (npm) was not found. Install it from nodejs.org, then press Set up again.')
  })

  it('npm there but not startable (a broken install): says it could not be started, not that the connection is bad', async () => {
    const { file } = fakeNpm({ executable: false })
    const r = await rig({ npm: file }).setup('codex')
    expect(r).toMatchObject({ ok: false, code: 'needs_node' })
    expect(r.message).toMatch(/could not be started/)
    expect(r.message).toMatch(/nodejs\.org/)
    expect(r.message).not.toMatch(NOT_THE_CONNECTION)
    expect(r.message).not.toContain(file) // no folder in the sentence
  })

  it('a timeout is a timeout: stopped, "press Set up again", the connection only as something to check if it keeps happening', async () => {
    const { file } = fakeNpm({ sleep: 30 })
    const t0 = Date.now()
    const r = await rig({ npm: file, setupTimeoutMs: 400 }).setup('codex')
    expect(Date.now() - t0).toBeLessThan(10_000) // the hung npm was ended, not waited for
    expect(r).toMatchObject({ ok: false, code: 'timeout' })
    expect(r.message).toMatch(/took too long and was stopped/)
    expect(r.message).toMatch(/if it keeps happening/i)
    expect(r.message).not.toMatch(/^Setting up took too long\. Check your internet connection and try again\.$/)
  })

  it('a failure it does not recognise says npm stopped, never blames the connection, and never repeats npm\'s own text (addresses, folders, passwords of a proxy)', async () => {
    const secret = 'hunter2-proxy-pass'
    const log: Array<[string, Record<string, unknown>]> = []
    const { file, dir } = fakeNpm({ exit: 1, stderr: `npm error code EWHATEVER\nnpm error proxy http://user:${secret}@proxy.corp.example:8080\nnpm error path ${'/very/secret/folder'}` })
    const r = await rig({ npm: file, log }).setup('codex')
    expect(r).toMatchObject({ ok: false, code: 'install_failed' })
    expect(r.message).toMatch(/npm stopped with an error/)
    expect(r.message).not.toMatch(NOT_THE_CONNECTION) // an unknown failure is not put down to the connection
    for (const text of [r.message ?? '', JSON.stringify(log)]) {
      expect(text).not.toContain(secret)
      expect(text).not.toContain('proxy.corp.example')
      expect(text).not.toContain('/very/secret/folder')
      expect(text).not.toContain(dir)
    }
  })

  it('the log carries the reason as one plain word, for a report, and the set-up that works is still ok', async () => {
    const log: Array<[string, Record<string, unknown>]> = []
    const bad = fakeNpm({ exit: 1, stderr: STACK_NPM_404 })
    await rig({ npm: bad.file, log }).setup('codex')
    expect(log.find(([m]) => m.includes('adapter set-up failed'))?.[1]).toMatchObject({ agent: 'codex', reason: 'not_found' })
    const good = fakeNpm({ exit: 0 })
    const ok = await rig({ npm: good.file }).setup('codex')
    expect(ok.ok).toBe(true)
    expect(ok.message).toBeUndefined()
  })

  it('every failure message is one or two plain sentences that end with something to do', async () => {
    const cases = [STACK_NPM_404, 'npm error code EACCES\nnpm error Error: EACCES: permission denied', 'npm error code ENOSPC', 'npm error code ENOTFOUND\nnpm error network x', 'npm error code CERT_HAS_EXPIRED', 'npm error code EWHATEVER']
    for (const stderr of cases) {
      const r = await rig({ npm: fakeNpm({ exit: 1, stderr }).file }).setup('codex')
      expect(r.ok).toBe(false)
      expect(r.message).toMatch(/^[A-Z][^\n]{20,260}[.]$/)
      expect(r.message).toMatch(/Set up again|Update Acira/)
    }
  })
})
