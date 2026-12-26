// JOB0 W2: a reply that is only inline thinking is EMPTY (the empty-reply ladder starts), a reply with an answer after the thinking is answered.
// Ported cases, hermes-agent tests/agent/test_think_scrubber.py (final-response strip, agent_runtime_helpers.strip_think_blocks): TestClosedPairs (closed pair; 5 tag variants),
// TestUnterminatedOpen.test_open_at_stream_start, TestOrphanClose.test_orphan_close_alone, TestChineseReasoningTags.test_final_response_strip_hides_chinese_tags,
// TestNamespacedReasoningTags.test_final_response_strip_hides_block_orphan_and_unterminated; and turn_empty_response.py:318-324 (inline thinking routes to the thinking-only reminder).
// Not ported (stream scrubber, we do not stream-scrub the reply text): the 9 split-delta cases.
import { describe, expect, it } from 'vitest'
import { lastWords, stripThinkBlocks, thinkingOnly, turnShape } from '../../src/runtime/turn-shape'

const msg = (...parts: Array<Record<string, unknown>>) => ({ parts }) as never
const text = (t: string) => ({ type: 'text', text: t })

describe('stripThinkBlocks (hermes strip_think_blocks)', () => {
  it.each([
    ['closed pair', '<think>reasoning</think>Hello world', 'Hello world'],
    ['think', '<think>x</think>Hello', 'Hello'],
    ['thinking', '<thinking>x</thinking>Hello', 'Hello'],
    ['reasoning', '<reasoning>x</reasoning>Hello', 'Hello'],
    ['thought', '<thought>x</thought>Hello', 'Hello'],
    ['REASONING_SCRATCHPAD', '<REASONING_SCRATCHPAD>x</REASONING_SCRATCHPAD>Hello', 'Hello'],
    ['mixed case', '<THINK>x</Think>Hello', 'Hello'],
    ['multi-line block', '<think>line one\nline two\n</think>\nAnswer.', '\nAnswer.'],
    ['open at stream start, never closed', '<think>reasoning text with no close', ''],
    ['unterminated after an answer line', 'Answer.\n<think>and then I kept going', 'Answer.'],
    ['orphan close alone', 'Hello</think>world', 'Helloworld'],
    ['chinese tags, closed and unterminated', '<反思>内部推理</反思>最终答案\n<推理>未闭合的推理', '最终答案'],
    ['chinese think', '<思考>secret</思考>答案', '答案'],
    ['namespaced block, orphan close, unterminated', 'a <mm:think>hidden</mm:think> b. Report.</mm:think>Fixed.\n<mm:think>open', 'a  b. Report.Fixed.'],
    ['no tag: identical', 'Hello world how are you?', 'Hello world how are you?'],
    ['empty', '', ''],
  ])('%s', (_n, input, expected) => {
    expect(stripThinkBlocks(input)).toBe(expected)
  })
})

describe('JOB0 W2: turnShape / thinkingOnly with inline thinking', () => {
  it('a reply that is only thinking is empty, and says so (thinking-only reminder, then the plain retries)', () => {
    for (const t of ['<think>I should open the page first.</think>', '<think>no close, ran out of tokens', '<thinking>\nplan\n</thinking>\n  ', '<think>a</think><think>b</think>']) {
      expect(turnShape(msg(text(t)))).toBe('empty')
      expect(thinkingOnly(msg(text(t)))).toBe(true)
    }
  })
  it('thinking and then an answer is answered; thinking after tools without words is tools_only', () => {
    expect(turnShape(msg(text('<think>hm</think>The answer is 4.')))).toBe('answered')
    expect(thinkingOnly(msg(text('<think>hm</think>The answer is 4.')))).toBe(false)
    expect(turnShape(msg({ type: 'tool-act', toolCallId: '1' }, text('<think>done?</think>')))).toBe('tools_only')
  })
  it('an empty text and a structured reasoning part alone stay empty / thinking-only as before', () => {
    expect(turnShape(msg(text('   ')))).toBe('empty')
    expect(thinkingOnly(msg(text(''), { type: 'reasoning', text: 'hmm' }))).toBe(true)
    expect(thinkingOnly(msg(text('')))).toBe(false)
  })
  it('lastWords shows the answer without the thinking, and nothing for an all-thinking reply', () => {
    expect(lastWords(msg(text('<think>a</think>Found it.')))).toBe('Found it.')
    expect(lastWords(msg(text('<think>a</think>')))).toBe('')
  })
})
