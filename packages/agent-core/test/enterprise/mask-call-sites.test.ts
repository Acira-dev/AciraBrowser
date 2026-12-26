// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE control 4: EVERY model call site of the manifest (runtime/model-call-sites.ts) passes through the masker. A model object is made in one place (providers/factory.ts createLanguageModel, which wraps
// every model that is not on this computer in providers/mask-model.ts); a coding agent Acira hosts reads page text only through the guard's envelope (policy/guard.ts maskPage). This test fails when a call site
// is registered with an entry point that has no masking path, or when a model is built anywhere but the one door.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ENTRY_POINTS, MODEL_CALL_SITES } from '../../src/runtime/model-call-sites'

const SRC = path.resolve(__dirname, '../../src')
const read = (rel: string): string => fs.readFileSync(path.join(SRC, rel), 'utf8')

/** How each entry point of the manifest is held to the masking rule. A NEW entry point must be added here, with the code that masks it, or this test fails. */
const MASKED_BY: Readonly<Record<string, { how: 'model_wrapper' | 'page_text_hook'; proof: ReadonlyArray<readonly [string, string]> }>> = {
  generateStructured: { how: 'model_wrapper', proof: [['providers/factory.ts', 'maskModel(']] },
  generateText: { how: 'model_wrapper', proof: [['providers/factory.ts', 'maskModel(']] },
  streamText: { how: 'model_wrapper', proof: [['providers/factory.ts', 'maskModel(']] },
  toolLoopAgent: { how: 'model_wrapper', proof: [['providers/factory.ts', 'maskModel(']] },
  createAciraAgent: { how: 'model_wrapper', proof: [['providers/factory.ts', 'maskModel(']] },
  createLanguageModel: { how: 'model_wrapper', proof: [['providers/factory.ts', 'export function createLanguageModel'], ['providers/factory.ts', 'maskModel(']] },
  createPresetModel: { how: 'model_wrapper', proof: [['providers/factory.ts', 'createPresetModel'], ['providers/factory.ts', 'maskModel(']] },
  providersModels: { how: 'model_wrapper', proof: [['providers/factory.ts', 'maskModel(']] },
  resolveModel: { how: 'model_wrapper', proof: [['providers/factory.ts', 'maskModel(']] },
  acpPrompt: { how: 'page_text_hook', proof: [['policy/guard.ts', 'maskPage'], ['enterprise/index.ts', 'maskPage']] },
}

describe('every model call site passes through the masker', () => {
  it('every entry point the manifest scans for has a masking path with proof in the code', () => {
    const missing = Object.keys(ENTRY_POINTS).filter((id) => !MASKED_BY[id])
    expect(missing, `entry points with no masking path: ${missing.join(', ')}`).toEqual([])
    for (const [id, m] of Object.entries(MASKED_BY)) for (const [file, text] of m.proof) expect(read(file), `${id}: "${text}" in ${file}`).toContain(text)
  })
  it('every registered call site uses an entry point that is masked', () => {
    for (const row of MODEL_CALL_SITES) expect(MASKED_BY[row.entry], `${row.file} (${row.entry})`).toBeTruthy()
  })
  it('the one door wraps what it builds, before the connection check and the mock alike', () => {
    const f = read('providers/factory.ts')
    const door = f.slice(f.indexOf('export function connectionIsCloud'), f.indexOf('function createLanguageModelUnmasked'))
    expect(door).toContain('maskModel(model')
    expect(door).toContain('activeManaged()')
    expect(door).toContain('ACIRA_MASK_MOCK')
  })
  it('no file outside providers/ builds a provider SDK model itself', () => {
    const offenders: string[] = []
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) { walk(p); continue }
        if (!/\.ts$/.test(e.name)) continue
        const rel = path.relative(SRC, p).replace(/\\/g, '/')
        if (rel.startsWith('providers/')) continue
        const text = fs.readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
        if (/\b(createAnthropic|createOpenAI|createGoogleGenerativeAI|createOpenAICompatible|createOpenRouter|createAmazonBedrock|createVertex|createAzure|createMistral|createGroq)\(/.test(text)) offenders.push(rel)
      }
    }
    walk(SRC)
    expect(offenders).toEqual([])
  })
  it('the model wrapper is also what lets a connection be refused: one door for the managed list', () => {
    expect(read('providers/factory.ts')).toContain('Your organisation does not allow this AI connection.')
  })
})
