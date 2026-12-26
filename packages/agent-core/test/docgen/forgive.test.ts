// SPDX-License-Identifier: AGPL-3.0-only
// D2 (campaign FIL-1): an 8B model invented slide layouts ("title_and_content", "title"), wrote slide text as "content", and repeated the same rejected call for
// twenty steps. The forgiving reader mends what has exactly one sensible reading; the agent loop applies it to a call the model-facing schema rejected.
import { describe, expect, it } from 'vitest'
import { createAciraAgent } from '../../src/agent'
import { mendFileInput } from '../../src/docgen/forgive'
import { createFileTool, parseFileSpec } from '../../src/tools/documents'
import { collect, fakeDispatch, scriptedModel, userMessage } from '../agent/helpers'

const slides = (input: unknown) => ((input as { spec: { slides: Array<Record<string, unknown>> } }).spec.slides)

describe('mendFileInput', () => {
  it('maps invented layouts to real ones and a slide text written as "content" becomes its bullets', () => {
    const out = mendFileInput({
      format: 'pptx',
      title: 'Deck',
      spec: {
        slides: [
          { layout: 'title_and_content', title: 'Overview', content: 'Aero 14 is light. Dune X1 is cheap. Ember 13 lasts longest.' },
          { layout: 'Title Slide', title: 'Laptops' },
          { layout: 'two columns', title: 'Compare', left: { bullets: ['a'] }, right: { bullets: ['b'] } },
          { title: 'Numbers', table: { columns: ['a'], rows: [['x']] } },
          { layout: 'Thank You', title: 'Done' },
        ],
      },
    })
    const s = slides(out)
    expect(s[0]).toEqual({ layout: 'bullets', title: 'Overview', bullets: ['Aero 14 is light.', 'Dune X1 is cheap.', 'Ember 13 lasts longest.'] })
    expect(s[1]).toEqual({ layout: 'section', title: 'Laptops' })
    expect(s[2]!.layout).toBe('two_column')
    expect(s[3]!.layout).toBe('table') // no layout at all: read from what the slide holds
    expect(s[4]!.layout).toBe('closing')
  })

  it('moves spec keys written next to "spec", reads a spec written as a JSON string, and names a format the way people do', () => {
    expect(mendFileInput({ format: 'pptx', title: 'D', slides: [{ layout: 'bullets', title: 'a', bullets: ['x'] }] })).toEqual({ format: 'pptx', title: 'D', spec: { slides: [{ layout: 'bullets', title: 'a', bullets: ['x'] }] } })
    expect(mendFileInput({ format: 'xlsx', spec: '{"sheets":[]}' })).toEqual({ format: 'xlsx', spec: { sheets: [] } })
    expect((mendFileInput({ format: 'Word', spec: { markdown: 'x' } }) as { format: string }).format).toBe('docx')
    expect((mendFileInput({ format: 'Excel', spec: { sheets: [] } }) as { format: string }).format).toBe('xlsx')
    expect((mendFileInput({ format: '.pptx', spec: { slides: [] } }) as { format: string }).format).toBe('pptx')
  })

  it('column types: "weight", "price", "string" are the real types; a plain column name becomes a header', () => {
    const out = mendFileInput({ format: 'xlsx', spec: { sheets: [{ name: 'S', columns: ['Laptop', { header: 'Price', type: 'Price' }, { header: 'Weight', type: 'weight' }, { name: 'Note', type: 'string' }], rows: [] }] } }) as {
      spec: { sheets: Array<{ columns: Array<Record<string, unknown>> }> }
    }
    expect(out.spec.sheets[0]!.columns).toEqual([{ header: 'Laptop' }, { header: 'Price', type: 'currency' }, { header: 'Weight', type: 'number' }, { header: 'Note', type: 'text' }])
  })

  it('a column type or layout that is still unknown after the aliases is read from the content instead of refused', () => {
    const out = mendFileInput({
      format: 'xlsx',
      spec: { sheets: [{ name: 'S', columns: [{ header: 'Battery', type: 'duration' }, { header: 'Price', type: 'currency' }], rows: [] }] },
    }) as { spec: { sheets: Array<{ columns: Array<Record<string, unknown>> }> } }
    expect(out.spec.sheets[0]!.columns).toEqual([{ header: 'Battery' }, { header: 'Price', type: 'currency' }])
    const deck = mendFileInput({ format: 'pptx', spec: { slides: [{ layout: 'agenda_with_icons', title: 'A', bullets: ['x'] }, { layout: 'fancy', title: 'B', table: { columns: ['a'], rows: [['1']] } }] } })
    expect(slides(deck).map((x) => x.layout)).toEqual(['bullets', 'table'])
  })

  it('a currency that is not a 3-letter code and a total that is not one of the five are dropped or renamed (the same rejected call was repeated three times)', () => {
    const out = mendFileInput({
      format: 'xlsx',
      spec: {
        sheets: [
          {
            name: 'S',
            columns: [{ header: 'Weight', type: 'currency', currency: 'kg' }, { header: 'Price', type: 'currency', currency: 'usd', total: 'avg' }, { header: 'Hours', currency: '$', total: 'whatever', decimals: 9 }],
            rows: [],
          },
        ],
      },
    }) as { spec: { sheets: Array<{ columns: Array<Record<string, unknown>> }> } }
    expect(out.spec.sheets[0]!.columns).toEqual([{ header: 'Weight' }, { header: 'Price', type: 'currency', currency: 'usd', total: 'average' }, { header: 'Hours' }])
  })

  it('returns the very same object when there is nothing to mend, never invents data, and survives garbage', () => {
    const good = { format: 'csv', title: 'T', spec: { columns: ['a'], rows: [[1]] } }
    expect(mendFileInput(good)).toBe(good)
    const noBody = mendFileInput({ format: 'pptx', spec: { slides: [{ layout: 'bullets', title: 'Only a title' }] } })
    expect(slides(noBody)[0]).toEqual({ layout: 'section', title: 'Only a title' }) // a divider, not made-up bullets
    for (const bad of [null, undefined, 'x', 3, [], { spec: 5 }]) expect(() => mendFileInput(bad)).not.toThrow()
  })

  it('a mended call passes the full validation (what the model meant is what gets built)', () => {
    const mended = mendFileInput({ format: 'pptx', slides: [{ layout: 'title_and_content', title: 'Overview', content: 'One point.' }, { layout: 'comparison', title: 'Versus', left: { bullets: ['a'] }, right: { bullets: ['b'] } }] }) as { format: 'pptx'; title?: string; spec: never }
    const parsed = parseFileSpec(mended)
    expect(parsed.format).toBe('pptx')
    expect((parsed.spec as { slides: unknown[] }).slides.length).toBe(2)
  })
})

describe('the agent loop repairs a rejected create_file call with the tool\'s own reader', () => {
  it('layout "title_and_content" + "content" reaches the dispatcher as a valid bullets slide (no refusal round trip)', async () => {
    const dispatch = fakeDispatch()
    const m = scriptedModel([
      { toolCalls: [{ name: 'create_file', args: { format: 'pptx', title: 'Deck', spec: { slides: [{ layout: 'title_and_content', title: 'Overview', content: 'Aero 14 is light.' }] } } }] },
      { text: 'Saved.' },
    ])
    const agent = createAciraAgent({ model: m.model, tools: [createFileTool], dispatch, system: 's', runId: 'r', workerId: 'w', provider: { kind: 'anthropic', model: 'claude-sonnet-5-5' } })
    await collect(await agent.streamUI({ uiMessages: [userMessage('make a deck')] }))
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(dispatch.mock.calls[0]![0]).toMatchObject({
      tool: 'create_file',
      args: { format: 'pptx', title: 'Deck', spec: { slides: [{ layout: 'bullets', title: 'Overview', bullets: ['Aero 14 is light.'] }] } },
    })
  })

  it('slides written next to spec and a missing title are accepted too', async () => {
    const dispatch = fakeDispatch()
    const m = scriptedModel([{ toolCalls: [{ name: 'create_file', args: { format: 'pptx', slides: [{ layout: 'bullets', title: 'Hello', bullets: ['a'] }] } }] }, { text: 'Saved.' }])
    const agent = createAciraAgent({ model: m.model, tools: [createFileTool], dispatch, system: 's', runId: 'r', workerId: 'w', provider: { kind: 'anthropic', model: 'claude-sonnet-5-5' } })
    await collect(await agent.streamUI({ uiMessages: [userMessage('make a deck')] }))
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(dispatch.mock.calls[0]![0]).toMatchObject({ args: { format: 'pptx', spec: { slides: [{ title: 'Hello' }] } } })
  })
})
