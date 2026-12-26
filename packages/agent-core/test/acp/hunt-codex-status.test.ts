// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 agent review (providers area), O5 (the team): only the words "Not logged in" mean the Codex CLI is signed out. Any other non-zero exit, a crash or a timeout says nothing about the login: it reads as "unknown",
// and "unknown" has its own plain sentence ("Acira cannot tell whether you are signed in").
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { detectAgents, parseCodexStatus } from '../../src/acp/detect'
import type { CaptureResult } from '../../src/acp/launch'

const r = (over: Partial<CaptureResult>): CaptureResult => ({ code: 0, stdout: '', stderr: '', timedOut: false, ...over })

describe('parseCodexStatus', () => {
  it('"Not logged in" is signed out, whichever stream and exit it comes with', () => {
    expect(parseCodexStatus(r({ code: 1, stderr: 'Not logged in' })).login).toBe('signed_out')
    expect(parseCodexStatus(r({ code: 0, stdout: 'Not logged in' })).login).toBe('signed_out')
    expect(parseCodexStatus(r({ code: 1, stdout: 'not logged in\n' })).login).toBe('signed_out')
  })

  it('"Logged in" with a good exit is signed in, with the plan when it says so', () => {
    expect(parseCodexStatus(r({ stdout: 'Logged in using ChatGPT' }))).toEqual({ login: 'signed_in', plan: 'ChatGPT' })
    expect(parseCodexStatus(r({ stderr: 'Logged in using an API key - sk-***' }))).toEqual({ login: 'signed_in', plan: 'API key' })
    expect(parseCodexStatus(r({ stdout: 'Logged in' })).login).toBe('signed_in')
  })

  it.each([
    ['an exit code of 2 with a usage text (a CLI that does not know the command)', r({ code: 2, stderr: "error: unrecognized subcommand 'status'\n\nUsage: codex login [OPTIONS]" })],
    ['a crash (a signal gives no exit code)', r({ code: null, stderr: 'Segmentation fault' })],
    ['an exit of 139 with no words', r({ code: 139 })],
    ['a panic that mentions credentials', r({ code: 101, stderr: "thread 'main' panicked at 'no credentials found in keyring backend'" })],
    ['a timeout', r({ code: null, timedOut: true })],
    ['a program that could not be started', r({ code: null, error: 'spawn EACCES' })],
    ['a good exit that says nothing', r({ code: 0 })],
    ['a failure with an odd exit and a log of "logged out" users', r({ code: 3, stderr: 'warn: 2 other users logged out' })],
    ['a non-zero exit even with "logged in" words', r({ code: 1, stdout: 'Logged in using ChatGPT' })],
  ])('%s reads as unknown, never as signed out', (_n, result) => {
    expect(parseCodexStatus(result).login).toBe('unknown')
  })
})

describe('what the person is told', () => {
  it('a Codex whose status command crashed is "cannot tell", not "installed but not signed in"', async () => {
    const adapters = mkdtempSync(join(tmpdir(), 'acira-hunt-ad-'))
    const bin = mkdtempSync(join(tmpdir(), 'acira-hunt-bin-'))
    writeFileSync(join(bin, 'codex'), '')
    // the adapter is there, so the only thing in question is the login
    const e = join(adapters, 'codex', 'node_modules', '@agentclientprotocol', 'codex-acp', 'dist')
    mkdirSync(e, { recursive: true })
    writeFileSync(join(e, 'index.js'), '')
    const run = async (file: string, args: string[]): Promise<CaptureResult> => {
      const key = `${file.split(/[\\/]/).pop()} ${args.join(' ')}`
      if (key.includes('codex --version')) return { code: 0, stdout: 'codex-cli 0.133.0', stderr: '', timedOut: false }
      if (key.includes('codex login status')) return { code: 134, stdout: '', stderr: 'fatal runtime error: failed to initialize the keyring', timedOut: false }
      return { code: 1, stdout: '', stderr: '', timedOut: false }
    }
    const d = await detectAgents({ adaptersDir: adapters, env: { PATH: bin }, platform: 'linux', run: run as never })
    expect(d.codex.view.login).toBe('unknown')
    expect(d.codex.view.status).not.toBe('needs_login')
    expect(d.codex.view.guidance).not.toMatch(/not signed in/)
  })

  it('a Codex that really says "Not logged in" still says how to sign in', async () => {
    const adapters = mkdtempSync(join(tmpdir(), 'acira-hunt-ad-'))
    const bin = mkdtempSync(join(tmpdir(), 'acira-hunt-bin-'))
    writeFileSync(join(bin, 'codex'), '')
    const e = join(adapters, 'codex', 'node_modules', '@agentclientprotocol', 'codex-acp', 'dist')
    mkdirSync(e, { recursive: true })
    writeFileSync(join(e, 'index.js'), '')
    const run = async (file: string, args: string[]): Promise<CaptureResult> => {
      const key = `${file.split(/[\\/]/).pop()} ${args.join(' ')}`
      if (key.includes('codex --version')) return { code: 0, stdout: 'codex-cli 0.133.0', stderr: '', timedOut: false }
      if (key.includes('codex login status')) return { code: 1, stdout: 'Not logged in', stderr: '', timedOut: false }
      return { code: 1, stdout: '', stderr: '', timedOut: false }
    }
    const d = await detectAgents({ adaptersDir: adapters, env: { PATH: bin }, platform: 'linux', run: run as never })
    expect(d.codex.view.login).toBe('signed_out')
    expect(d.codex.view.status).toBe('needs_login')
  })
})
