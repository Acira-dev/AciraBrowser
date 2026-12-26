// SPDX-License-Identifier: AGPL-3.0-only
// D2 (closure audit N-02): the file tools ride on EVERY step they are offered, so their schema has a token budget, and they are only offered on file
// intent. This test keeps both promises: the size of the schema the model receives, and who gets it.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { fileIntent, fileToolOffered } from '../../src/docgen/intent'
import { createBrowserTools, createDocumentTools, readFileTool } from '../../src/tools'
import { specHelp, FILE_FORMATS } from '../../src/docgen/help'

/** What the provider is sent for a tool: name + description + the JSON schema of its arguments. ~3.6 characters per token for this kind of text. */
const chars = (t: { name: string; description: string; inputSchema: unknown }): number => JSON.stringify({ name: t.name, description: t.description, parameters: z.toJSONSchema(t.inputSchema as never) }).length
const tokens = (n: number): number => Math.round(n / 3.6)

describe('schema budget', () => {
  const [createFile, help] = createDocumentTools()
  it('create_file + file_spec_help fit in 1,850 tokens even with closed shapes (it was about 9,000 for the six tools it replaces)', () => {
    const both = tokens(chars(createFile!) + chars(help!))
    expect(both).toBeLessThanOrEqual(1850)
    expect(tokens(chars(createFile!))).toBeLessThanOrEqual(1700)
    expect(tokens(chars(help!))).toBeLessThanOrEqual(200)
    expect(tokens(chars(readFileTool))).toBeLessThanOrEqual(400)
    // and together far below the browser toolset the model carries anyway
    const browser = createBrowserTools().reduce((a, t) => a + chars(t), 0)
    expect(chars(createFile!) + chars(help!) + chars(readFileTool)).toBeLessThan(browser / 2)
  })

  it('there is exactly one create tool; the per-format detail lives in the help text, not the schema', () => {
    expect(createDocumentTools().map((t) => t.name)).toEqual(['create_file', 'file_spec_help'])
    for (const f of FILE_FORMATS) {
      expect(specHelp(f).length).toBeGreaterThan(200)
      expect(tokens(specHelp(f).length)).toBeLessThan(1300) // one lookup stays cheap too
    }
    const schema = JSON.stringify(z.toJSONSchema(createFile!.inputSchema as never))
    expect(schema).not.toContain('Lowest price') // the examples and per-layout guidance are explained on demand
    expect(schema).not.toContain('(a fraction: 0.15 shows 15%)')
  })

  it('every top-level property the model can fill is in the compact schema', () => {
    const js = z.toJSONSchema(createFile!.inputSchema as never) as { properties: Record<string, unknown>; required: string[] }
    expect(Object.keys(js.properties).sort()).toEqual(['fileName', 'format', 'saveAs', 'spec', 'title'])
    expect(js.required.sort()).toEqual(['format', 'spec']) // title is optional: a model that leaves it out or puts it in spec still gets its file
  })
})

describe('file intent', () => {
  const yes = [
    'Research these 5 laptops and give me a comparison spreadsheet and a 6-slide deck',
    'turn this page into a Word report',
    'export this table to CSV',
    'save it as a PDF',
    'Make me a presentation about our Q3 results',
    'put the prices in an Excel sheet',
    'fais-moi un rapport sur ces prix',
    'erstelle eine Tabelle als Bericht',
    'in Word please',
  ]
  const no = [
    'Buy the blue mug on https://shop.test',
    'Find the cheapest flight to Lisbon next Friday',
    'Sign in to my bank and tell me the balance',
    'In your own words, what does this page say?',
    'Summarize this article in 3 bullets',
    'Fill in the contact form with my details',
  ]
  it.each(yes)('offers the file tools for: %s', (text) => expect(fileIntent([text], false).make).toBe(true))
  it.each(no)('keeps them out for: %s', (text) => expect(fileIntent([text], false)).toEqual({ make: false, read: false, formats: [] }))

  it('an attached file offers read_file (not create_file); asking for a file offers both', () => {
    expect(fileIntent(['what does this say?'], true)).toEqual({ make: false, read: true, formats: [] })
    expect(fileIntent(['summarize this as a report'], true)).toEqual({ make: true, read: true, formats: ['docx'] })
  })

  it('the built-in "research to a file" skill carries its own file intent (its default deliverable names a Word report)', async () => {
    const { getLibrarySkill } = await import('../../src/skills/library')
    const skill = getLibrarySkill('research-to-file')!
    const deliverable = skill.params.find((p) => p.key === 'deliverable')!.default!
    expect(fileIntent([skill.prompt.replace('{{deliverable}}', deliverable)], false).make).toBe(true)
    expect(skill.rules.every((r) => r.decision !== 'allow')).toBe(true) // it only reads: purchases, posts and sends stay blocked
  })

  it('only the file tools are filtered', () => {
    const none = fileIntent(['buy a mug'], false)
    expect(fileToolOffered('create_file', none)).toBe(false)
    expect(fileToolOffered('file_spec_help', none)).toBe(false)
    expect(fileToolOffered('read_file', none)).toBe(false)
    expect(fileToolOffered('navigate', none)).toBe(true)
    expect(fileToolOffered('create_file', fileIntent(['a deck'], false))).toBe(true)
    expect(fileToolOffered('read_file', fileIntent(['a deck'], false))).toBe(true)
  })
})
