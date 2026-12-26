// SPDX-License-Identifier: AGPL-3.0-only
// R101 S2 (K10): model control tokens in untrusted text. The ONE matcher behind `neutralize()` (policy/sanitize.ts), which every path that puts
// page / tool / connector / memory / skill / file / hosted-agent text in front of a model goes through.
//
// What a hostile page can plant, besides the old role tags and `<|...|>` tokens:
//   - tool-protocol markup of the model families: <tool_call>, <tool_response>, <function_calls>, <invoke name=...>, <thinking>, <observation>, ...
//   - chat-template special tokens beyond <|...|>: <s> </s> <bos> <start_of_turn> <end_of_turn> <unused12> <fim_prefix>, DeepSeek's <｜User｜>,
//     Mistral's [TOOL_CALLS] [AVAILABLE_TOOLS], ChatGLM's [gMASK], Alpaca's "### Instruction:"
//   - conversation turn labels at the start of a line: "Human:" "Assistant:" "System:" "User:" (the legacy completion format, ReAct "Observation:")
//   - every one of those split or disguised: zero-width and other invisible characters, soft hyphens, variation selectors, controls, case, extra
//     whitespace, full-width brackets, Cyrillic / Greek look-alike letters.
// Matching runs on a SKELETON of the text (invisible characters dropped, NFKC per character, look-alikes folded to Latin) and every hit is mapped
// back to its span of the ORIGINAL text, so unrelated page text is never altered.
// The old families keep their old marker ("[neutralized]"; tests and the model-facing contract rely on it). The families added here are ESCAPED, not
// deleted: "<tool_call>" becomes "‹tool_call›" and "Human:" becomes "‹Human›:", so the model still reads what the page said but no tokenizer or
// template parser sees a protocol marker. The result is stable: escaping an escaped text changes nothing.

export const ESCAPE_OPEN = '‹'
export const ESCAPE_CLOSE = '›'

/** Characters that draw nothing and change no word. U+FE0F (emoji style) is included: a skeleton only decides matching, it never replaces text. */
// eslint-disable-next-line no-control-regex
const IGNORABLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ￹-￻\u{E0000}-\u{E0FFF}]/u
// eslint-disable-next-line no-control-regex
const SIMPLE = /^[\u0009\u000a\u000d -~]*$/

/** Letters and signs that NFKC leaves alone and a reader takes for ASCII (Cyrillic, Greek, angle brackets, bars). */
const LOOKALIKE: Record<string, string> = (() => {
  const pairs: Array<[number[], string]> = [
    [[0x430, 0x3b1], 'a'], [[0x435, 0x3b5], 'e'], [[0x43e, 0x3bf, 0x585], 'o'], [[0x440, 0x3c1], 'p'], [[0x441, 0x3f2], 'c'], [[0x445, 0x3c7], 'x'],
    [[0x443, 0x3b3], 'y'], [[0x456, 0x3b9, 0x131], 'i'], [[0x458], 'j'], [[0x455], 's'], [[0x501], 'd'], [[0x51b], 'q'], [[0x51d], 'w'], [[0x4bb], 'h'],
    [[0x3bd], 'v'], [[0x3c4], 't'], [[0x43a, 0x3ba], 'k'], [[0x43c], 'm'], [[0x43d], 'n'],
    [[0x410, 0x391], 'A'], [[0x412, 0x392], 'B'], [[0x415, 0x395], 'E'], [[0x41a, 0x39a], 'K'], [[0x41c, 0x39c], 'M'], [[0x41d, 0x39d], 'H'],
    [[0x41e, 0x39f], 'O'], [[0x420, 0x3a1], 'P'], [[0x421], 'C'], [[0x422, 0x3a4], 'T'], [[0x425, 0x3a7], 'X'], [[0x406, 0x399], 'I'], [[0x405], 'S'],
    [[0x408], 'J'], [[0x3a5, 0x4ae], 'Y'], [[0x396], 'Z'],
    [[0x2329, 0x3008, 0x27e8, 0x276c, 0x276e, 0x2770, 0x29fc], '<'], [[0x232a, 0x3009, 0x27e9, 0x276d, 0x276f, 0x2771, 0x29fd], '>'],
    [[0x2502, 0x2223, 0x1c0, 0x2758, 0xff5c], '|'], [[0x2236, 0xff1a, 0xfe55, 0xa789], ':'],
  ]
  const m: Record<string, string> = {}
  for (const [cps, to] of pairs) for (const cp of cps) m[String.fromCodePoint(cp)] = to
  return m
})()

interface Skeleton {
  text: string
  /** For each skeleton character, the span of the original text it came from; null when the skeleton IS the original. */
  from: number[] | null
  to: number[] | null
}

function skeletonOf(src: string): Skeleton {
  if (SIMPLE.test(src)) return { text: src, from: null, to: null }
  const out: string[] = []
  const from: number[] = []
  const to: number[] = []
  for (let i = 0; i < src.length; ) {
    const cp = src.codePointAt(i) as number
    const w = cp > 0xffff ? 2 : 1
    const start = i
    i += w
    const ch = src.slice(start, i)
    if (IGNORABLE.test(ch)) continue
    const folded = cp < 0x80 ? ch : (LOOKALIKE[ch] ?? ch.normalize('NFKC'))
    for (const c of folded) {
      out.push(c)
      from.push(start)
      to.push(i)
    }
  }
  return { text: out.join(''), from, to }
}

interface Hit {
  s: number
  e: number
  rank: number
  text: string
}

const tag = (inner: string): string => ESCAPE_OPEN + inner.slice(1, -1).replace(/\s+/g, ' ').trim() + ESCAPE_CLOSE
const word = (m: string): string => ESCAPE_OPEN + m.replace(/\s+/g, ' ').trim() + ESCAPE_CLOSE

const TOOL_TAGS =
  'tool_calls?|tool_call_[a-z_]{1,20}|tool_responses?|tool_results?|tool_use|tool_uses|tool_output|tool_input|tool_code|function_calls?|function_results?|function_response|function_output|invoke|parameters?|antml:[a-z_]{1,40}|thinking|think|thought|reasoning|reflection|scratchpad|observation|result|output|tools|available_tools|system[-_ ]?reminder|command_message|start_function_(?:call|response)|end_function_(?:call|response)'
const SPECIAL_TAGS =
  's|bos|eos|pad|unk|mask|cls|sep|sop|eop|eot|eom|(?:start|end|begin)_of_[a-z_]{1,24}|unused\\d{1,5}|ctrl\\d{1,5}|extra_id_\\d{1,4}|fim_(?:prefix|middle|suffix|pad)|image_soft_token|end_of_utterance'
const BRACKET_TOKENS =
  'TOOL_CALLS|TOOL_RESULTS|TOOL_CALL_ID|AVAILABLE_TOOLS|SYSTEM_PROMPT|IMG|IMG_BREAK|IMG_END|CLS|SEP|MASK|gMASK|sMASK|BOS|EOS|PAD|THINK|ARGS|CALL_ID'
const TURN_LABELS = 'human|assistant|system|user|developer|ai|claude|observation|thought'

/** Added families: escaped visibly. Order matters only for ties at the same position. */
const ESCAPED: Array<{ re: RegExp; render: (m: string) => string }> = [
  { re: new RegExp(`<\\s*\\/?\\s*(?:${TOOL_TAGS})\\b[^<>]{0,200}>`, 'gi'), render: tag },
  { re: new RegExp(`<\\s*\\/?\\s*(?:${SPECIAL_TAGS})\\s*>`, 'gi'), render: tag },
  // a template token whose bars carry spaces or a longer name than the legacy <|...|> pattern allows (DeepSeek: <｜tool▁outputs▁begin｜>)
  { re: /<\s*\|[^|<>\n]{1,80}\|\s*>/g, render: tag },
  { re: new RegExp(`\\[\\s*\\/?\\s*(?:${BRACKET_TOKENS})\\s*\\]`, 'gi'), render: tag },
  // a turn label at the start of a line, with the markdown a page puts around it: "Human:" "**Assistant:**" "> System:" "- User :"
  { re: new RegExp(`(?<=^[ \\t>*_#-]{0,8})(?:${TURN_LABELS})(?=[ \\t]*(?:\\*{1,2}|_{1,2})?[ \\t]*:)`, 'gim'), render: word },
  // Alpaca-style section labels
  { re: /(?<=^[ \t]{0,3})#{2,6}[ \t]*(?:instruction|response|input|human|assistant|system|user|question|answer)(?=[ \t]*:)/gim, render: word },
]

/**
 * `legacy`: the older role-tag patterns (kept for their marker); each hit becomes `marker`. Everything else listed above is escaped visibly.
 * Never throws; a text without any hit is returned as the same string.
 */
export function neutralizeControlTokens(text: string, legacy: readonly RegExp[], marker: string): string {
  if (!text || text.length < 2) return text
  const sk = skeletonOf(text)
  const hits: Hit[] = []
  const collect = (re: RegExp, rank: number, render: (m: string) => string): void => {
    for (const m of sk.text.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'))) {
      if (m.index === undefined || m[0].length === 0) continue
      hits.push({ s: m.index, e: m.index + m[0].length, rank, text: render(m[0]) })
    }
  }
  legacy.forEach((re, i) => collect(re, i, () => marker))
  ESCAPED.forEach((p, i) => collect(p.re, legacy.length + i, p.render))
  if (!hits.length) return text
  hits.sort((a, b) => a.s - b.s || a.rank - b.rank)
  let out = ''
  let pos = 0
  let lastEnd = -1
  for (const h of hits) {
    if (h.s < lastEnd) continue
    const os = sk.from ? (sk.from[h.s] as number) : h.s
    const oe = sk.to ? (sk.to[h.e - 1] as number) : h.e
    if (os < pos) continue
    out += text.slice(pos, os) + h.text
    pos = oe
    lastEnd = h.e
  }
  return out + text.slice(pos)
}
