// SPDX-License-Identifier: AGPL-3.0-only
// R101 SEC-L2b (S2 item 6, K6): a local model server that other computers can reach is said plainly when it is added (pure: nothing is probed). Supply chain: the lockfiles of the apps are checked
// like agent-core's, and the projects whose only install scripts are the reviewed ones install with ignore-scripts.
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { localServerExposure, ollamaListensBeyondThisComputer } from '../../src/providers/local-exposure'
// @ts-expect-error a plain .mjs script
import { APP_LOCKS, checkLock } from '../../scripts/check-lock.mjs'

describe('a model server other computers can reach', () => {
  it('an address on the network is said; this computer is not', () => {
    expect(localServerExposure('http://192.168.1.20:11434', {})?.id).toBe('say.provider.on_network')
    expect(localServerExposure('http://gpu-box.local:8080/v1', {})?.id).toBe('say.provider.on_network')
    expect(localServerExposure('http://localhost:11434', {})).toBeUndefined()
    expect(localServerExposure('http://127.0.0.1:1234/v1', {})).toBeUndefined()
    expect(localServerExposure('https://api.openai.com/v1', {})).toBeUndefined() // a cloud provider is not a "local server"
    expect(localServerExposure(undefined, {})).toBeUndefined()
  })
  it('this computer’s Ollama bound to every address is said', () => {
    for (const host of ['0.0.0.0', '0.0.0.0:11434', 'http://0.0.0.0:11434', '192.168.1.5:11434']) expect(ollamaListensBeyondThisComputer({ OLLAMA_HOST: host }), host).toBe(true)
    for (const host of ['', '127.0.0.1:11435', ':11435', 'http://localhost:11435', 'localhost']) expect(ollamaListensBeyondThisComputer({ OLLAMA_HOST: host }), host).toBe(false)
    expect(localServerExposure('http://localhost:11434', { OLLAMA_HOST: '0.0.0.0' })?.id).toBe('say.provider.listens_everywhere')
    expect(localServerExposure('http://localhost:11434', { OLLAMA_HOST: '127.0.0.1' })).toBeUndefined()
  })
})

describe('supply chain: the apps’ lockfiles and install scripts', () => {
  const read = (p: string): any => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'))
  it('every app lockfile passes the same check (sha512 on every package, registry only, reviewed install scripts)', () => {
    for (const app of APP_LOCKS as Array<{ dir: string; allow: string[] }>) {
      expect(checkLock(read(`../../../../${app.dir}/package-lock.json`), read(`../../../../${app.dir}/package.json`), null, app.allow), app.dir).toEqual([])
    }
  })
  it('refuses an app package from a git source or with an unreviewed install script', () => {
    const lock = read('../../../../apps/agent-panel/package-lock.json')
    const name = Object.keys(lock.packages).find((k) => k.startsWith('node_modules/') && !lock.packages[k].hasInstallScript)!
    const bad = JSON.parse(JSON.stringify(lock))
    bad.packages[name].hasInstallScript = true
    expect(checkLock(bad, read('../../../../apps/agent-panel/package.json'), null, ['esbuild', 'fsevents']).join('\n')).toMatch(/runs an install script/)
    const git = JSON.parse(JSON.stringify(lock))
    git.packages[name].resolved = 'git+https://github.com/x/y.git'
    expect(checkLock(git, read('../../../../apps/agent-panel/package.json'), null, ['esbuild', 'fsevents']).join('\n')).toMatch(/registry\.npmjs\.org/)
  })
  it('agent-core and the panel install with ignore-scripts (their only install scripts are the reviewed esbuild and fsevents; a clean `npm ci` with it was run: esbuild, tsc and vite work)', () => {
    for (const dir of ['../../.npmrc', '../../../../apps/agent-panel/.npmrc']) {
      expect(existsSync(new URL(dir, import.meta.url)), dir).toBe(true)
      expect(readFileSync(new URL(dir, import.meta.url), 'utf8')).toMatch(/^ignore-scripts=true$/m)
    }
  })
})
