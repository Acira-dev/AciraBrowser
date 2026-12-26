// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Design audit of 25 Dec, A3-51. The second line of an AI that is marked "Experimental" was two pieces: the words, and a mark that began with its own dot and stood 6 px further right. So the
// dot had a double gap before it, and where the line broke it could stand alone. The line is one run now: the words, a dot that cannot leave them, one blank, the mark (which keeps its tip).
import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../../app/registry'
import { setIpcForTests } from '../../ipc/client'
import type { ProviderInfo } from '../../ipc/types'
import { appStore } from '../../state/app'
import { ModelSection } from './ModelSection'
import { EXPERIMENTAL_TIP } from './providerTemplates'

const local: ProviderInfo = { id: 'p2', kind: 'ollama', model: 'llama3.1:8b', hasKey: false, local: true, experimental: true }
const keyed: ProviderInfo = { id: 'p5', kind: 'openai-compatible' as ProviderInfo['kind'], model: 'tiny-1', hasKey: true, keyLast4: '3f9a', experimental: true }
const plain: ProviderInfo = { id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }
const NBSP = ' '
const line = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-provider-id="${id}"] .ap-provider__head > .ap-muted`)!

beforeEach(() => { setRegistryForTests(buildRegistry({})); setIpcForTests({ invoke: (async () => ({ models: [] })) as never }) })
afterEach(() => { setRegistryForTests(undefined); setIpcForTests(undefined) })

describe('Settings > Your AI > Model: the second line of an "Experimental" AI (A3-51)', () => {
  it('is one run: the words, a dot that stays with them, one blank, the mark', () => {
    appStore.set(s => ({ ...s, providers: [plain, local, keyed], providersLoaded: true, settings: {} }))
    render(<ModelSection />)
    expect(line('p2').textContent).toBe(`On this computer${NBSP}· Experimental`)
    expect(line('p5').textContent).toBe(`Key saved · ends in 3f9a${NBSP}· Experimental`)
    expect(line('p1').textContent).toBe('Key saved · ends in 3f9a') // an AI without the mark has no dot at its end
    for (const id of ['p2', 'p5']) {
      expect(line(id).textContent).not.toMatch(/\s{2,}/)
      expect(line(id).textContent).not.toMatch(/·\s*·/)
    }
  })

  it('the mark is the word alone, with its tip: the dot is not part of the piece that could be pushed away from the words', () => {
    appStore.set(s => ({ ...s, providers: [local], providersLoaded: true, settings: {} }))
    render(<ModelSection />)
    const mark = line('p2').querySelector('.ap-provider__exp')!
    expect(mark.textContent).toBe('Experimental')
    expect(mark).toHaveAttribute('title', EXPERIMENTAL_TIP)
  })

  it('and it has no gap of its own in the row', () => {
    const css = readFileSync(join(__dirname, 'modelpage.css'), 'utf8')
    expect(css).toMatch(/\.app \.ap-settings__page \.ap-conn \.ap-provider__exp \{[^}]*margin-left: 0;/)
  })
})
