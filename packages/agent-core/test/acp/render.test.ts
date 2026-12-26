// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { AnswerStream, textOfContent } from '../../src/acp/render'

function make(over: { scrub?: (t: string) => string; maxChars?: number } = {}) {
  const chunks: Array<{ type: string; [k: string]: unknown }> = []
  const saved: Array<{ id: string; role: string; parts: Array<Record<string, unknown>> }> = []
  const s = new AnswerStream({ chunk: (c) => chunks.push(c), save: (m) => saved.push(m) }, { messageId: 'msg1', runId: 'run1', chatId: 'chat1', maxChars: over.maxChars ?? 1000, ...(over.scrub ? { scrub: over.scrub } : {}) })
  return { s, chunks, saved }
}

describe('AnswerStream: the hosted agent\'s words in the chat', () => {
  it('streams text and thinking as the same UI chunks Acira\'s own agent uses, in order, and saves the message', () => {
    const { s, chunks, saved } = make()
    s.thought('Let me look. ')
    s.thought('The page has a form.')
    s.text('I opened ')
    s.text('the page.')
    expect(s.finish()).toBe('I opened the page.')
    expect(chunks.map((c) => c.type)).toEqual(['start', 'start-step', 'reasoning-start', 'reasoning-delta', 'reasoning-delta', 'reasoning-end', 'text-start', 'text-delta', 'text-delta', 'text-end', 'finish-step', 'finish'])
    expect(chunks[0]).toMatchObject({ messageId: 'msg1', messageMetadata: { runId: 'run1', chatId: 'chat1' } })
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ id: 'msg1', role: 'assistant' })
    expect(saved[0]!.parts).toEqual([
      { type: 'reasoning', text: 'Let me look. The page has a form.', state: 'done' },
      { type: 'text', text: 'I opened the page.', state: 'done' },
    ])
  })

  it('scrubs registered secrets from what the agent writes, before it is shown or saved', () => {
    const { s, chunks, saved } = make({ scrub: (t) => t.replaceAll('hunter2', '[secret]') })
    s.text('The password is hunter2.')
    s.finish()
    expect(JSON.stringify(chunks)).not.toContain('hunter2')
    expect(JSON.stringify(saved)).not.toContain('hunter2')
    expect(saved[0]!.parts[0]).toMatchObject({ text: 'The password is [secret].' })
  })

  it('caps the output and says so', () => {
    const { s, saved } = make({ maxChars: 10 })
    s.text('0123456789ABCDEF')
    s.text('more')
    s.finish()
    expect(s.truncated).toBe(true)
    expect(saved[0]!.parts[0]).toMatchObject({ text: '0123456789' })
  })

  it('writes nothing when the agent wrote nothing, and finishing twice is harmless', () => {
    const { s, chunks, saved } = make()
    expect(s.hasText).toBe(false)
    expect(s.finish()).toBe('')
    s.finish()
    s.text('late')
    expect(chunks).toEqual([])
    expect(saved).toEqual([])
  })

  it('only shows text blocks', () => {
    expect(textOfContent({ type: 'text', text: 'a' })).toBe('a')
    expect(textOfContent({ type: 'image', data: 'x' })).toBe('')
    expect(textOfContent(undefined)).toBe('')
  })
})

// R101 W-ACP (founder W6): "which model tho" was answered "</system-reminder>\n\nI'm Claude Code on Sonnet 4.6." The agent program wraps its turns in harness markup of its own and a model that
// has seen it can echo a piece of it. None of that family reaches the bubble, the saved message, a sentence or a title.
describe('AnswerStream: the agent program\'s own harness markup never reaches the person', () => {
  const run = (...pieces: string[]) => {
    const { s, chunks, saved } = make()
    for (const p of pieces) s.text(p)
    const answer = s.finish()
    return { answer, shown: chunks.filter((c) => c.type === 'text-delta').map((c) => String(c.delta)).join(''), saved }
  }

  it('the exact leaked text: a stray closing tag and its blank line are dropped, the answer starts at its first word', () => {
    const r = run("</system-reminder>\n\nI'm Claude Code on Sonnet 4.6.")
    expect(r.answer).toBe("I'm Claude Code on Sonnet 4.6.")
    expect(r.shown).toBe("I'm Claude Code on Sonnet 4.6.")
    expect(JSON.stringify(r.saved)).not.toMatch(/system-reminder/)
  })

  it('a tag split across pieces is still caught (the streaming form holds a possible tag back)', () => {
    expect(run('</sys', 'tem-remin', "der>\n", "I'm Claude Code.").answer).toBe("I'm Claude Code.")
    expect(run('<', 'system-reminder>', 'hidden plumbing', '</system-reminder>', 'Visible.').answer).toBe('Visible.')
  })

  it('a whole block with its content is dropped, in the middle of an answer too; the words around it stay', () => {
    expect(run('Sure. <system-reminder>The date is today.</system-reminder>Here it is.').answer).toBe('Sure. Here it is.')
    expect(run('A <task-notification>x</task-notification>B <command-name>/model</command-name>C').answer).toBe('A B C')
  })

  it('an opening tag whose block never closes is dropped with what follows it; text before it stays', () => {
    expect(run('Answer first. <system-reminder>never closed and not for you').answer).toBe('Answer first.')
  })

  it('ordinary angle brackets are untouched: a comparison, an HTML example, a half-typed tag at the very end', () => {
    expect(run('Use a < b and <div class="x">hi</div> or <b>bold</b>.').answer).toBe('Use a < b and <div class="x">hi</div> or <b>bold</b>.')
    expect(run('The tag is <sys').answer).toBe('The tag is <sys')
    expect(run('2 < 3 and 5 > 4').answer).toBe('2 < 3 and 5 > 4')
  })

  it('thinking is cleaned the same way', () => {
    const { s, saved } = make()
    s.thought('</system-reminder>Let me check.')
    s.text('Done.')
    s.finish()
    expect(saved[0]!.parts).toEqual([
      { type: 'reasoning', text: 'Let me check.', state: 'done' },
      { type: 'text', text: 'Done.', state: 'done' },
    ])
  })

  it('stripAgentMarkup cleans a whole sentence (the ledger sentence and a title)', async () => {
    const { stripAgentMarkup } = await import('../../src/acp/render')
    expect(stripAgentMarkup("</system-reminder>\nI'm Claude Code on Sonnet 4.6.")).toBe("I'm Claude Code on Sonnet 4.6.")
    expect(stripAgentMarkup('Warning: <system-reminder>x</system-reminder> model not found')).toBe('Warning:  model not found')
    expect(stripAgentMarkup('plain text')).toBe('plain text')
  })
})

describe('AnswerStream: words before and after a step are separate paragraphs', () => {
  it('"...to your cart." then, after a tool call, "Done" reads as two paragraphs, not "cart.Done"', () => {
    const { s } = make()
    s.text("I'll open the shop and add the first product to your cart.")
    s.breakParagraph() // a tool call happened
    s.text('Done: added the headphones.')
    expect(s.finish()).toBe("I'll open the shop and add the first product to your cart.\n\nDone: added the headphones.")
  })

  it('no break when nothing was written yet, none when the text already ends in a newline, and several tool calls make one break', () => {
    const a = make().s
    a.breakParagraph()
    a.text('First words.')
    expect(a.finish()).toBe('First words.')
    const b = make().s
    b.text('Line one.\n')
    b.breakParagraph()
    b.text('Line two.')
    expect(b.finish()).toBe('Line one.\nLine two.')
    const c = make().s
    c.text('Before.')
    c.breakParagraph()
    c.breakParagraph()
    c.text('After.')
    expect(c.finish()).toBe('Before.\n\nAfter.')
  })
})
