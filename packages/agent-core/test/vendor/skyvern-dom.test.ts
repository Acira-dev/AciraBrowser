// The vendored Skyvern page script (vendor/skyvern-dom): its own 12 original Node test scripts run unmodified against the patched file, the patch is exactly what PATCH.json lists, every
// vendored file matches PROVENANCE.json, and the script contains nothing that sends a request or draws into the page.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readLf, readLfBytes } from './lf'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { wrapInIsolatedScope } from '../../src/cdp/dom-probe-source'

const here = path.dirname(fileURLToPath(import.meta.url))
const vendorDir = path.resolve(here, '../../../../vendor/skyvern-dom')
const domFile = path.join(vendorDir, 'skyvern/webeye/scraper/domUtils.js')
const sha = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex')
// RULED 13 Dec 2026 (REDS3, the team): the pin is of the upstream LF bytes; the file is read with CRLF turned into LF (test/vendor/lf.ts), a real change still fails (lf-pin.test.ts)
const read = (rel: string): string => readLf(path.join(vendorDir, rel))

const scripts = readdirSync(path.join(vendorDir, 'tests/unit')).filter((f) => f.endsWith('.js')).sort()

describe('vendor/skyvern-dom: the original test scripts', () => {
  test('all 12 original scripts are present', () => {
    expect(scripts).toHaveLength(12)
  })
  for (const script of scripts) {
    test(`${script} exits 0`, () => {
      const args = [path.join('tests/unit', script)]
      let tmp: string | undefined
      if (script === 'test_domutils_injection_scope.js') {
        // the original takes the raw script and the wrapped script as arguments; the wrapped one is produced by OUR wrapper (src/cdp/dom-probe-source.ts)
        tmp = mkdtempSync(path.join(tmpdir(), 'dom-probe-'))
        const wrapped = path.join(tmp, 'wrapped.js')
        writeFileSync(wrapped, wrapInIsolatedScope(readLf(domFile)))
        args.push(domFile, wrapped)
      }
      try {
        // the vendored scripts are CommonJS .js files: under a repository whose package.json says "type": "module" (Acira's root) node would read them as ES modules and `require` is not defined. They are fed on stdin as CommonJS, unmodified, with the folder they sit in as the working folder (their own relative paths and arguments stay what they were).
        const r = spawnSync(process.execPath, ['--input-type=commonjs', '-', ...args.slice(1)], { cwd: path.join(vendorDir, 'tests/unit'), input: readFileSync(path.join(vendorDir, args[0]), 'utf8'), encoding: 'utf8', timeout: 90_000 })
        if (r.status !== 0) throw new Error(`${script} failed (exit ${r.status})\n${r.stdout.slice(-1500)}\n${r.stderr.slice(-1500)}`)
        expect(r.status).toBe(0)
        expect(r.stdout).not.toMatch(/\bFAIL\b/)
      } finally {
        if (tmp) rmSync(tmp, { recursive: true, force: true })
      }
    }, 100_000)
  }
})

describe('vendor/skyvern-dom: provenance and patch', () => {
  const prov = JSON.parse(read('PROVENANCE.json')) as { files: Array<{ target: string; sha256: string; upstream_sha256?: string }> }
  const patch = JSON.parse(read('PATCH.json')) as {
    upstream: { sha256: string; lines: number }
    header: string[]
    helpers: string[]
    edits: Array<{ line: number; original: string; patched: string }>
    inserts: Array<{ after: number; text: string }>
    patched: { sha256: string }
  }

  test('every vendored file has the SHA256 PROVENANCE.json records', () => {
    for (const f of prov.files) expect(sha(readLfBytes(path.join(vendorDir, f.target))), f.target).toBe(f.sha256)
  })

  test('the patched script is the upstream script plus exactly the lines of PATCH.json (undoing the patch gives the upstream SHA256)', () => {
    const text = read('skyvern/webeye/scraper/domUtils.js')
    expect(sha(text)).toBe(patch.patched.sha256)
    const lines = text.split('\n').slice(patch.header.length + patch.helpers.length)
    // inserted lines first (highest line first), then the edited lines at their original positions
    for (const ins of [...patch.inserts].sort((a, b) => b.after - a.after)) {
      expect(lines[ins.after], 'the inserted line').toBe(ins.text)
      lines.splice(ins.after, 1)
    }
    for (const e of patch.edits) {
      expect(lines[e.line - 1], `patched line ${e.line}`).toBe(e.patched)
      lines[e.line - 1] = e.original
    }
    expect(lines).toHaveLength(patch.upstream.lines)
    expect(sha(lines.join('\n'))).toBe(patch.upstream.sha256)
  })

  test('the patch is small and every edited line carries what it replaces', () => {
    expect(patch.edits.length + patch.inserts.length + patch.header.length + patch.helpers.length).toBeLessThanOrEqual(40)
    for (const e of patch.edits) expect(e.original).not.toBe(e.patched)
  })

  test('the script sends no request and draws nothing into the page', () => {
    const text = read('skyvern/webeye/scraper/domUtils.js')
    const code = text.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
    expect(code).not.toMatch(/\bfetch\s*\(/)
    expect(code).not.toMatch(/XMLHttpRequest|sendBeacon|new WebSocket|new EventSource|importScripts/)
    expect(code).not.toMatch(/documentElement\.appendChild\(parent\)/)
    // the only attribute writes left: the original-behaviour fallbacks of the `noStamp: false` default, the removal of the ids (a no-op when none were written), and the write on the INERT clone
    // that otpSafeHtml builds (never attached to the page)
    const writes = code.split('\n').filter((l) => /\.setAttribute\(|\.removeAttribute\(/.test(l))
    for (const l of writes) expect(l, l).toMatch(/_acira\?\.noStamp|\bremoveAttribute\("unique_id"\)|^\s*input\.setAttribute\($/)
  })
})
