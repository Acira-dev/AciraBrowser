// SPDX-License-Identifier: AGPL-3.0-only
// Premium pass (10 Dec): Acira has no AI of its own, so a sentence about what the connected AI did names it. The host tells the core which AI (setSayAi); say() then writes the sentence's {ai} twin
// (id + "Ai", say-ai.ts) with the AI as a parameter, and its English (what stored history and external agents read) names the AI. With none connected nothing changes.
import { afterEach, describe, expect, it } from 'vitest'
import { say, sayEnglish, sy, SAY_EN, setSayAi, sayAi } from '../src/say'
import { SAY_AI_EN } from '../src/say-ai'
import { reasonSay, reasonText } from '../src/policy/reasons'

afterEach(() => setSayAi(''))

describe('say() names the connected AI', () => {
  it('keeps the sentences about Acira while no AI is told', () => {
    expect(say('say.why.integrity.influenced')).toEqual({ id: 'say.why.integrity.influenced' })
    expect(sayEnglish(say('say.why.integrity.influenced'))).toBe(SAY_EN['say.why.integrity.influenced'])
  })
  it('writes the twin with the AI as a parameter once the host has told the core', () => {
    setSayAi('Claude')
    expect(sayAi()).toBe('Claude')
    expect(say('say.why.integrity.influenced')).toEqual({ id: 'say.why.integrity.influencedAi', p: { ai: 'Claude' } })
    expect(sayEnglish(say('say.why.integrity.influenced'))).toBe(SAY_AI_EN['say.why.integrity.influencedAi'].replace('{ai}', 'Claude'))
    expect(sayEnglish(say('say.why.integrity.influenced'))).toContain('instructions aimed at Claude')
  })
  it('keeps the other parameters and a sentence without a twin untouched', () => {
    setSayAi('ChatGPT')
    expect(say('say.notice.integrity_refused', { site: 'a.example', to: 'b.example' })).toEqual({ id: 'say.notice.integrity_refusedAi', p: { site: 'a.example', to: 'b.example', ai: 'ChatGPT' } })
    expect(sy('say.notice.integrity_refused', { site: 'a.example', to: 'b.example' }).sentence).toContain('instructions aimed at ChatGPT')
    expect(say('say.step.tabs')).toEqual({ id: 'say.step.tabs' })
  })
  it('names the AI in the reasons a question is asked where the reason is about the AI', () => {
    setSayAi('Claude')
    expect(reasonSay('why.integrity.influenced').id).toBe('say.why.integrity.influencedAi')
    expect(reasonText('why.integrity.influenced')).toBe(SAY_AI_EN['say.why.integrity.influencedAi'].replace('{ai}', 'Claude'))
  })
  // 14.12 H31 (the team, 23 Dec): "the agent" is the doer in every line about tasks, whichever AI is connected; the AI is named only where a line is about the AI itself
  it('H31: a sentence about what the agent does says the agent, with or without an AI connected', () => {
    for (const ai of ['', 'Claude']) {
      setSayAi(ai)
      expect(say('say.why.read_only')).toEqual({ id: 'say.why.read_only' })
      expect(sayEnglish(say('say.why.read_only'))).toBe('This chat is Read only, so the agent cannot change anything.')
      expect(sy('say.act.access_given', { who: 'Alex' }).sentence).toBe('Let the agent use Alex')
      expect(reasonText('why.read_only')).toBe('This chat is Read only, so the agent cannot change anything.')
    }
  })
  it('has the English of every twin beside a base sentence, naming {ai}', () => {
    for (const [id, text] of Object.entries(SAY_AI_EN)) {
      expect(id.slice(0, -2) in SAY_EN, id).toBe(true)
      expect(text, id).toContain('{ai}')
    }
  })
  it('cleans the name it is given', () => {
    setSayAi('  Cl\naude  ')
    expect(sayAi()).toBe('Cl aude')
  })
})
