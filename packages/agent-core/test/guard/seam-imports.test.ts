// SPDX-License-Identifier: AGPL-3.0-only
// SEAM1 import lint: the gate reaches the moved decisions (the question model's `decideAsk`, the learned-answer decision symbols) only through the DecisionClient.
// Other helpers of policy/ask-model (clearance building, flow tests) are not decisions of group 1 and move in later units.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '..', '..', 'src', 'runtime')
const MOVED = ['decideAsk', 'CLASS_LEARNING', 'LEARNABLE_REASON', 'isNeverLearn', 'learnableDecision']

/** every named import of the file: `{ symbols, from }` (handles multi-line imports, `type` modifiers and `as` aliases) */
function importsOf(src: string): Array<{ symbols: string[]; from: string }> {
  const out: Array<{ symbols: string[]; from: string }> = []
  for (const m of src.matchAll(/import\s+(?:type\s+)?(?:[\w$]+\s*,\s*)?(?:\{([^}]*)\}|\*\s+as\s+[\w$]+|[\w$]+)\s+from\s+['"]([^'"]+)['"]/g)) {
    const symbols = (m[1] ?? '').split(',').map((s) => s.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!.trim()).filter(Boolean)
    out.push({ symbols, from: m[2]! })
  }
  return out
}

describe('seam1 import lint', () => {
  for (const file of ['dispatcher.ts', 'ask-gate.ts']) {
    const imports = importsOf(readFileSync(join(root, file), 'utf8'))
    it(`${file} does not import the moved decision symbols`, () => {
      const bad = imports.flatMap((i) => i.symbols.filter((s) => MOVED.includes(s)).map((s) => `${s} from ${i.from}`))
      expect(bad).toEqual([])
    })
    it(`${file} does not import the decision modules' moved parts under another name (no decideAsk text at all)`, () => {
      const src = readFileSync(join(root, file), 'utf8')
      expect(/\bdecideAsk\b/.test(src.replace(/\/\/[^\n]*/g, ''))).toBe(false)
    })
  }
  it('the lint itself sees imports (self-check)', () => {
    const all = importsOf(readFileSync(join(root, 'ask-gate.ts'), 'utf8'))
    expect(all.some((i) => i.from === '../guard')).toBe(true)
    expect(importsOf(readFileSync(join(root, 'run-manager.ts'), 'utf8')).some((i) => i.symbols.includes('decideAsk'))).toBe(true) // the known sync site, listed in the report
  })
  // SEAM2 group 2: the data-leaving decision, the doubt, the held doubt, the click-effect table and the typing rule are reached only through the client (guard/calls.ts)
  const GROUP2 = ['decideEgress', 'decideDoubt', 'decideHeldDoubt', 'decideClickEffect', 'typingTrafficRelease', 'typingTrafficReleaseReference', 'decideTypingTraffic']
  const files2: Array<[string, string]> = [['runtime', 'dispatcher.ts'], ['runtime', 'ask-gate.ts'], ['runtime', 'run-manager.ts'], ['runtime', 'trial-shell.ts'], ['quarantine', 'gate.ts']]
  for (const [dir, file] of files2) {
    it(`${dir}/${file} does not import the group-2 decision functions`, () => {
      const src = readFileSync(join(root, '..', dir, file), 'utf8')
      const bad = importsOf(src).flatMap((i) => i.symbols.filter((s) => GROUP2.includes(s)).map((s) => `${s} from ${i.from}`))
      expect(bad).toEqual([])
      for (const s of GROUP2) expect(new RegExp(`\\b${s}\\b`).test(src.replace(/\/\/[^\n]*/g, '')), s).toBe(false)
    })
  }
  // SEAM2 groups 3 / 4: the engine decision, the triggers and the limit numbers
  const GROUP34 = ['decide', 'computeTriggers', 'decideTriggers', 'engineInputOf', 'DEFAULT_BUDGET', 'EFFECT_LIMITS', 'DUPLICATE_WINDOW_MS']
  for (const file of ['dispatcher.ts', 'ask-gate.ts', 'run-manager.ts']) {
    it(`runtime/${file} does not import the group-3 / group-4 decision symbols`, () => {
      const bad = importsOf(readFileSync(join(root, file), 'utf8')).flatMap((i) => i.symbols.filter((s) => GROUP34.includes(s)).map((s) => `${s} from ${i.from}`))
      expect(bad).toEqual([])
    })
  }
  // SEAM3 group 6: the step decision (lattice, engine composition, sensitive pack, company floor ordering) is reached only through guard/calls.ts stepVia
  const GROUP6 = ['evaluateClassified', 'decideStepRecord', 'decideEval', 'decideOne', 'decideExplainRecord', 'evalRecordOf', 'oneRecordOf', 'applyManagedFloor', 'applySensitivePack', 'withRenewal', 'askWhenGrantEnded', 'defaultRowFor', 'managedHitsOf']
  for (const file of ['dispatcher.ts', 'ask-gate.ts', 'run-manager.ts']) {
    it(`runtime/${file} does not import or name the group-6 step-decision functions, nor the modules that hold them`, () => {
      const src = readFileSync(join(root, file), 'utf8')
      const imports = importsOf(src)
      const bad = imports.flatMap((i) => i.symbols.filter((s) => GROUP6.includes(s)).map((s) => `${s} from ${i.from}`))
      expect(bad).toEqual([])
      const code = src.replace(/\/\/[^\n]*/g, '')
      for (const s of GROUP6) expect(new RegExp(`\\b${s}\\b`).test(code), s).toBe(false)
      // (policy/defaults is imported for rule-id constants, not for a decision: `defaultRowFor` is in GROUP6 above)
      const modules = imports.filter((i) => /policy\/(evaluator|step-decide|managed-floor|rule-renewal)$/.test(i.from) && i.symbols.length > 0)
      expect(modules.map((i) => i.from)).toEqual([])
    })
  }
  it('the dispatcher reaches the step decision through stepVia (no direct policy.evaluate / evaluateAs call left in the step gate)', () => {
    const code = readFileSync(join(root, 'dispatcher.ts'), 'utf8').replace(/\/\/[^\n]*/g, '')
    expect(importsOf(code).some((i) => i.from === '../guard/calls' && i.symbols.includes('stepVia'))).toBe(true)
    // the remaining direct uses: the 3 listed SYNCHRONOUS paths (download event, page-opened tab, the effect guard's held-set callback) and, inside stepVerdict /
    // stepVerdictAs, the record form's lookup + the fallback of a policy with no record form (a test double) = 4
    const direct = [...code.matchAll(/g\.policy\.evaluate(?:As)?\b/g)].length
    expect(direct).toBe(7)
  })
  it('ask-gate reaches the decision through ../guard', () => {
    expect(importsOf(readFileSync(join(root, 'ask-gate.ts'), 'utf8')).some((i) => i.from === '../guard' && i.symbols.includes('LocalDecisionClient'))).toBe(true)
  })
})
