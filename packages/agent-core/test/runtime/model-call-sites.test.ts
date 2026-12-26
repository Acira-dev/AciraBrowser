// SPDX-License-Identifier: AGPL-3.0-only
// R101 SEC-L1 (hole 3): a static scan of src/ that FAILS when a place that builds a model request is added without being registered in runtime/model-call-sites.ts with the gate
// that holds it, when a registered call site disappears (the row is stale), or when the code that is said to enforce the rule is not there.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ENTRY_POINTS, MODEL_CALL_SITES } from '../../src/runtime/model-call-sites'

const SRC = join(__dirname, '..', '..', 'src')
const SELF = 'runtime/model-call-sites.ts'

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

/** Code with comments blanked (a mention in a comment is not a call). */
const code = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')

function scan(): Map<string, number> {
  const found = new Map<string, number>()
  for (const f of walk(SRC)) {
    const rel = relative(SRC, f).split(sep).join('/')
    if (rel === SELF) continue
    const text = code(readFileSync(f, 'utf8'))
    for (const [id, re] of Object.entries(ENTRY_POINTS)) {
      const n = text.match(new RegExp(re, 'g'))?.length ?? 0
      if (n > 0) found.set(`${rel} :: ${id}`, n)
    }
  }
  return found
}

describe('every place that builds a model request is registered with the gate that holds it', () => {
  const found = scan()
  const registered = new Map<string, number>()
  for (const r of MODEL_CALL_SITES) registered.set(`${r.file} :: ${r.entry}`, (registered.get(`${r.file} :: ${r.entry}`) ?? 0) + r.count)

  it('no model call site exists that is not in the manifest (add the row, name the gate, add the proof)', () => {
    const missing = [...found].filter(([k, n]) => (registered.get(k) ?? 0) !== n && !registered.has(k)).map(([k, n]) => `${k} x${n}`)
    expect(missing, `UNREGISTERED model call site(s): register them in src/runtime/model-call-sites.ts with the gate that keeps stays-local content out of the request`).toEqual([])
  })

  it('the number of calls in a registered file matches (a second call in a file that has a row is a new call site too)', () => {
    const wrong = [...registered].filter(([k, n]) => n > 0 && (found.get(k) ?? 0) !== n).map(([k, n]) => `${k}: manifest ${n}, source ${found.get(k) ?? 0}`)
    expect(wrong).toEqual([])
  })

  it('every entry point of the manifest is one the scan knows, and every row names a gate and its proof', () => {
    for (const r of MODEL_CALL_SITES) {
      expect(Object.keys(ENTRY_POINTS), `${r.file} ${r.entry}`).toContain(r.entry)
      expect(r.sends.length, `${r.file} says what it sends`).toBeGreaterThan(10)
      expect(r.proof.length, `${r.file} ${r.entry} names the code that holds the rule`).toBeGreaterThan(0)
    }
  })

  it('the code that is said to enforce each rule is really there', () => {
    const missing: string[] = []
    for (const r of MODEL_CALL_SITES) {
      for (const [file, needle] of r.proof) {
        const text = readFileSync(join(SRC, file), 'utf8')
        if (!text.includes(needle)) missing.push(`${r.file} :: ${r.entry} -> ${file} lacks "${needle}"`)
      }
    }
    expect(missing).toEqual([])
  })

  it('the places that write titles, summaries, compaction, the answer check and the read-back make no model request at all', () => {
    const files = ['runtime/chat-title.ts', 'runtime/answer-inspector.ts', 'runtime/summary.ts', 'agent/compaction.ts', 'agent/compaction-content.ts', 'agent/compaction-tokens.ts', 'runtime/digest.ts',
      // R101 LAND6: code the landing of FIX-1 added after this scan was written: who a send reaches is counted from the page's own DOM, deterministically (never a model's reading)
      'quarantine/recipients-read.ts', 'cdp/recipients-js.ts']
    for (const f of files) {
      const text = code(readFileSync(join(SRC, f), 'utf8'))
      for (const [id, re] of Object.entries(ENTRY_POINTS)) expect(new RegExp(re).test(text), `${f} must not call ${id}`).toBe(false)
      expect(/from 'ai'/.test(text) && /\b(generateText|streamText|ToolLoopAgent|generateObject)\b/.test(text), `${f} must not use a model`).toBe(false)
    }
  })
})
