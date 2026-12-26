// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { buildRegistry, getRegistry } from './registry'

const Comp = () => null

describe('feature registry', () => {
  it('tolerates empty, missing and malformed feature modules', () => {
    const reg = buildRegistry({ a: { feature: {} }, b: {}, c: undefined, d: null, e: { feature: 42 }, f: { feature: { settings: { id: 'x' } } } } as never)
    expect(reg.settings).toEqual([])
    expect(reg.eventRenderers).toEqual({})
    expect(reg.ProfileBadge).toBeUndefined()
    expect(reg.resultActions).toEqual([])
  })

  it('orders settings sections canonically regardless of feature folder order', () => {
    const sec = (id: string) => ({ settings: { id, title: id, Component: Comp } })
    const reg = buildRegistry({
      '../features/safety/index.ts': { feature: sec('safety') },
      '../features/rules/index.ts': { feature: sec('rules') },
      '../features/model/index.ts': { feature: sec('model') },
      '../features/vault/index.ts': { feature: sec('vault') },
      '../features/replay/index.ts': { feature: sec('privacy') },
      '../features/phone/index.ts': { feature: sec('phone') },
      '../features/import/index.ts': { feature: sec('import') },
      '../features/extra/index.ts': { feature: sec('zzz-unknown') },
    })
    expect(reg.settings.map(s => s.id)).toEqual(['model', 'rules', 'vault', 'phone', 'privacy', 'import', 'safety', 'zzz-unknown'])
  })

  it('accepts several sections from one feature, and event renderers by type (first wins)', () => {
    const R1 = () => null
    const R2 = () => null
    const reg = buildRegistry({
      a: { feature: { settings: [{ id: 'agents', title: 'Connect an agent', Component: Comp }, { id: 'connectors', title: 'Connectors', Component: Comp }], eventRenderers: { 'quarantine.opened': R1 } } },
      b: { feature: { eventRenderers: { 'quarantine.opened': R2, 'quarantine.decided': R2 } } },
    })
    expect(reg.settings.map(s => s.id)).toEqual(['agents', 'connectors'])
    expect(reg.eventRenderers['quarantine.opened']).toBe(R1)
    expect(reg.eventRenderers['quarantine.decided']).toBe(R2)
  })

  it('the live glob loads (stubs are empty) and exposes the Model section', () => {
    const reg = getRegistry()
    expect(reg.settings.map(s => s.id)).toContain('model')
  })
})

describe('composer chips', () => {
  it('collects a registered chip and a module-level MemoryChip / ComposerChip export once', () => {
    const Chip = () => null
    const Other = () => null
    const reg = buildRegistry({ a: { feature: { composerChips: [Chip] } }, b: { feature: {}, MemoryChip: Other }, c: { feature: {}, MemoryChip: Chip } })
    expect(reg.composerChips).toEqual([Chip, Other])
  })
})
