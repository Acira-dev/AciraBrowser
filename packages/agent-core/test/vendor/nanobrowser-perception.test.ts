// The vendored page perception (vendor/nanobrowser-perception): every file is byte for byte the upstream file (PROVENANCE.json), the patch is empty, the seven original
// test files sit next to it and run under `vitest run` as they are (73 tests, see the files under vendor/.../core/__tests__), and the perception code reads a page only.
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { readLfBytes } from './lf'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url))
const dir = path.resolve(here, '../../vendor/nanobrowser-perception')
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')

const prov = JSON.parse(readFileSync(path.join(dir, 'PROVENANCE.json'), 'utf8')) as {
  commit: string
  files: Array<{ target: string; sha256: string; bytes: number }>
}
const patch = JSON.parse(readFileSync(path.join(dir, 'PATCH.json'), 'utf8')) as { edits: unknown[]; inserts: unknown[]; header: unknown[]; helpers: unknown[]; skipped_original_tests: unknown[] }

describe('vendor/nanobrowser-perception', () => {
  test('every vendored file has the SHA256 PROVENANCE.json records (byte for byte upstream)', () => {
    expect(prov.commit).toMatch(/^[0-9a-f]{40}$/)
    for (const f of prov.files) {
      // RULED 13 Dec 2026 (REDS3, the team): the pin is of the upstream LF bytes; the file is read with CRLF turned into LF (test/vendor/lf.ts), a real change still fails (lf-pin.test.ts)
      const bytes = readLfBytes(path.join(dir, f.target))
      expect(bytes.length, f.target).toBe(f.bytes)
      expect(sha(bytes), f.target).toBe(f.sha256)
    }
  })

  test('there is no file the provenance does not list, and the patch is empty', () => {
    const listed = new Set(prov.files.map((f) => f.target))
    const onDisk: string[] = []
    const walk = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name)
        if (e.isDirectory()) walk(p)
        else onDisk.push(path.relative(dir, p).split(path.sep).join('/'))
      }
    }
    for (const sub of ['src', 'LICENSE']) {
      if (sub === 'src') walk(path.join(dir, sub))
      else onDisk.push(sub)
    }
    for (const f of onDisk) expect(listed.has(f), f).toBe(true)
    expect(patch.edits).toHaveLength(0)
    expect(patch.inserts).toHaveLength(0)
    expect(patch.header).toHaveLength(0)
    expect(patch.helpers).toHaveLength(0)
    expect(patch.skipped_original_tests).toHaveLength(0)
  })

  test('the seven original test files and their recorded pages are present (73 tests run by vitest itself)', () => {
    const tests = prov.files.filter((f) => f.target.endsWith('.test.ts')).map((f) => path.basename(f.target)).sort()
    expect(tests).toEqual(['deep.test.ts', 'diff.test.ts', 'layout.test.ts', 'masking.test.ts', 'outline.test.ts', 'refs.test.ts', 'window.test.ts'])
    const count = tests.reduce((n, t) => {
      const text = readFileSync(path.join(dir, 'src/browser-control/core/__tests__', t), 'utf8')
      return n + (text.match(/^\s*(it|test)\(/gm)?.length ?? 0)
    }, 0)
    expect(count).toBe(73)
    expect(prov.files.filter((f) => f.target.includes('/payloads/'))).toHaveLength(8)
  })

  test('the perception code only reads: no input, no request, no navigation, no script run in the page', () => {
    const perception = prov.files.filter((f) => f.target.includes('/core/perception/') || /\/core\/(refs|text|hash|site|ports)\.ts$/.test(f.target))
    expect(perception.length).toBeGreaterThanOrEqual(14)
    for (const f of perception) {
      const code = readFileSync(path.join(dir, f.target), 'utf8')
        .split('\n')
        .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
        .join('\n')
      expect(code, f.target).not.toMatch(/Input\.dispatch|Runtime\.(evaluate|callFunctionOn)|Page\.(navigate|reload|setDocumentContent)|Emulation\.|\bfetch\s*\(|XMLHttpRequest|sendBeacon|new WebSocket|chrome\.(tabs|scripting|debugger)/)
    }
    // the CDP methods the capture sends, all of them reads
    const capture = readFileSync(path.join(dir, 'src/browser-control/core/perception/capture.ts'), 'utf8')
    const methods = [...capture.matchAll(/['"]((?:DOM|Accessibility|DOMSnapshot|Page)\.[A-Za-z]+)['"]/g)].map((m) => m[1]).sort()
    expect([...new Set(methods)]).toEqual(['Accessibility.enable', 'Accessibility.getFullAXTree', 'DOM.describeNode', 'DOM.enable', 'DOM.getBoxModel', 'DOM.getFrameOwner', 'DOMSnapshot.captureSnapshot', 'Page.getLayoutMetrics'])
  })
})
