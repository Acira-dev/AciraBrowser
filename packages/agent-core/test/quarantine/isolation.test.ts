// SPDX-License-Identifier: AGPL-3.0-only
// Structural isolation (21 §1.3, §5 case 10): quarantine/investigator/** must not reach anything effect-capable.
// The test walks the REAL import graph (transitively) from every file in that directory.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = resolve(__dirname, '../../src')
const INV = join(SRC, 'quarantine', 'investigator')

const FORBIDDEN_DIRS = ['cdp', 'tools', 'runtime', 'policy', 'store', 'profiles', 'providers', 'agent', 'vault', 'platform']
const FORBIDDEN_QUARANTINE_FILES = ['rule-store', 'gate', 'clearance', 'backtest', 'structured-adapter', 'details', 'engine', 'fact-rules', 'default-rules']
const ALLOWED_PACKAGES = new Set(['zod'])

function listTs(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...listTs(p))
    else if (/\.(ts|tsx|mts)$/.test(name)) out.push(p)
  }
  return out
}

function importsOf(src: string): string[] {
  const out: string[] = []
  const re = /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)/g
  for (const m of src.matchAll(re)) out.push((m[1] ?? m[2] ?? m[3])!)
  return out
}

function resolveRel(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec)
  for (const cand of [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), base]) if (existsSync(cand) && statSync(cand).isFile()) return cand
  return null
}

function walkGraph(entries: string[]): { files: Set<string>; packages: Set<string>; unresolved: string[] } {
  const files = new Set<string>()
  const packages = new Set<string>()
  const unresolved: string[] = []
  const stack = [...entries]
  while (stack.length) {
    const f = stack.pop()!
    if (files.has(f)) continue
    files.add(f)
    for (const spec of importsOf(readFileSync(f, 'utf8'))) {
      if (spec.startsWith('.')) {
        const r = resolveRel(f, spec)
        if (!r) unresolved.push(`${relative(SRC, f)} -> ${spec}`)
        else stack.push(r)
      } else packages.add(spec)
    }
  }
  return { files, packages, unresolved }
}

describe('investigator isolation (import graph)', () => {
  const entries = listTs(INV)
  const graph = walkGraph(entries)

  it('the investigator directory exists and has the expected modules', () => {
    expect(entries.map((e) => relative(INV, e).replace(/\\/g, '/')).sort()).toEqual(['limiter.ts', 'prompt.ts', 'run.ts', 'snapshot.ts'])
  })

  it('every relative import resolves', () => {
    expect(graph.unresolved).toEqual([])
  })

  it('the transitive graph never touches cdp, tools, runtime, policy, store, profiles, providers or agent', () => {
    const bad = [...graph.files].map((f) => relative(SRC, f).split(sep)).filter((parts) => FORBIDDEN_DIRS.includes(parts[0]!))
    expect(bad).toEqual([])
  })

  it('the transitive graph never touches rule-store write APIs, the gate, clearances, engine or rule files', () => {
    const q = [...graph.files]
      .map((f) => relative(join(SRC, 'quarantine'), f).replace(/\\/g, '/'))
      .filter((p) => !p.startsWith('..') && !p.startsWith('investigator/'))
      .map((p) => p.replace(/\.tsx?$/, ''))
    for (const f of q) expect(FORBIDDEN_QUARANTINE_FILES, `investigator imports quarantine/${f}`).not.toContain(f)
    // what it may use outside its own directory: facts vocabulary and local types only
    expect(q.sort()).toEqual(['facts', 'types'])
  })

  it('only zod (and node builtins listed here) are imported as packages; no electron, fs, net, child_process', () => {
    const pkgs = [...graph.packages].filter((p) => !p.startsWith('../') && !p.startsWith('./'))
    const extra = pkgs.filter((p) => !ALLOWED_PACKAGES.has(p))
    expect(extra).toEqual([])
  })

  it('contains no dynamic-code or network primitives', () => {
    for (const f of entries) {
      const src = readFileSync(f, 'utf8')
      expect(src, f).not.toMatch(/\beval\s*\(|new Function\s*\(|\bfetch\s*\(|XMLHttpRequest|WebSocket|child_process|process\.env|require\(/)
    }
  })

  it('run.ts always passes an empty tools object and the closed schema to the structured call', () => {
    const src = readFileSync(join(INV, 'run.ts'), 'utf8')
    expect(src).toMatch(/tools:\s*\{\}/)
    expect(src).toMatch(/schema:\s*AFactsSchema/)
  })
})
