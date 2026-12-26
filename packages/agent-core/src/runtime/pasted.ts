// SPDX-License-Identifier: AGPL-3.0-only
// R101 ENGINE5a (S4b / S10): what the person TYPED as an instruction versus what they PASTED. A pasted block (a forwarded mail, a document, a long text, a fenced or quoted block) is material that may hold
// private data and may carry a stranger's links: it is a private SOURCE of the run (the data-leaving decision then treats the run as holding private data), it is NOT "the person's own words" for the
// rule that lets the model compose an address / text from them, and a link inside it does NOT name a site. Only the instruction part is the person's own writing. The paste signal is the intent
// parser's own (policy/intent.ts instructionOf: a message over its paste length, or with more lines than a typed task, that is not one typed paragraph: only its short first line is the instruction),
// plus the quoted / fenced blocks of withoutQuotedBlocks. No thresholds of the parser are changed here.

import { instructionOf, KNOWN_SITES } from '../policy/intent'

/**
 * R101 ENGINE3 (reviewer S6 / C): a block the person PASTED or QUOTED (a forwarded stranger's mail, a quoted page) is not their words for "which sites did they name": quoted prose of 40+
 * characters ("...", “...”, «...»), lines that start with '>' and a fenced block are taken out before sites are read from the message. A short quote of one address ("https://x.test") stays.
 */
export function withoutQuotedBlocks(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^[ \t]*>.*$/gm, ' ')
    .replace(/"([^"]{40,})"|“([^”]{40,})”|«([^»]{40,})»/g, (m, _a, _b, _c, at: number, whole: string) => (!/\s/.test(m.slice(1, -1).trim()) || searchSubjectQuote(m, whole.slice(0, at)) ? m : ' '))
}

/**
 * Agent review round 2 (19 Dec 2026, the founder: "whats the point of our agent if it cant search such things"): the words the person puts in quotation marks as WHAT TO SEARCH FOR ("search reddit for "how do agent
 * browsers handle privacy and security"", "google "best practices for agentic browsers in 2026"") are their own search words, the way people write an exact phrase, not a block they pasted. Read as material, the
 * whole message was a private source and every search with those words, or near them, was held. Only a quote that the search verb governs directly: the verb right before it, or the verb, up to four words, and a
 * preposition ("for", "about", "titled" ...) right before it; or the verb and the one site it searches ("search on reddit "...""); one line of at most 160 characters. A quoted mail or page ("the supplier wrote "..."", "find the mail where Sam wrote "...""), a quote over several lines
 * and a long paste stay material, exactly as before.
 */
const SEARCH_VERB = String.raw`(?:search(?:es|ed|ing)?|look(?:s|ed|ing)?\s+(?:up|for)|lookup|google|googling|find|busca(?:r)?|cherche(?:r)?|recherche(?:r)?|suche(?:n)?|cerca(?:re)?|procure|pesquis(?:e|ar))`
const SEARCH_SUBJECT_LEAD = new RegExp(String.raw`(?:^|[^\p{L}\p{N}])${SEARCH_VERB}(?:\s*:?|\s+(?:on|in|en|sur|auf|im|su|em|no|na)\s+[^\s"\u201c\u201d\u00ab\u00bb.!?;\n]+\s*:?|(?:\s+[^\s"\u201c\u201d\u00ab\u00bb.!?;\n]+){0,4}?\s+(?:for|about|on|up|titled|called|named|mentioning|containing|with the (?:phrase|words|title)|the (?:phrase|words|query|terms?)|nach|pour|sur|por|para|per|sobre)\s*:?)\s*$`, 'iu')
/** review review (19 Dec): the search verb is refused in its own clause ("do not search for "...""; "never google "...""): the quote is what NOT to send */
const NEGATED_BEFORE = /\b(?:not|don['’]?t|dont|never|no|without|avoid|stop|cannot|can['’]?t|won['’]?t|nor|ne|pas|nicht|nie|nunca|jamais|mai|non|nao|sin|ohne|senza|sem)\b/i
/** review review (19 Dec): the sentence gives the quote to someone else ("from the mail: please search for "..."", "Sam wrote ... "...""): copied material, not the person's own search words */
const ATTRIBUTED = /^\s*(?:from|fwd?|forwarded|re)\b[^:\n]{0,80}:|\b(?:from (?:the|this|that|his|her|their|my|an?|our) (?:mail|e-?mail|message|letter|text|chat|dm|post|page|doc(?:ument)?|note|ticket|screenshot)|wrote|writes|said|says|asked|asks|quoted|forwarded|according to|told (?:me|us)|sent me)\b/i
function searchSubjectQuote(quote: string, before: string): boolean {
  if (quote.length > 162 || /[\r\n]/.test(quote)) return false
  const line = before.slice(before.lastIndexOf('\n') + 1)
  if (ATTRIBUTED.test(line)) return false
  const sentence = line.slice(Math.max(0, line.search(/[^.!?;]*$/))).slice(-160)
  const lead = SEARCH_SUBJECT_LEAD.exec(sentence)
  if (!lead) return false
  // the clause the verb sits in, up to the verb: a refusal there makes the quote forbidden, never a search request
  const clause = sentence.slice(0, lead.index + 1).split(/[,:]|\s(?:and|but|then|just|only)\s/).pop() ?? ''
  return !NEGATED_BEFORE.test(clause)
}

/**
 * Agent review round 2 (19 Dec 2026, review review RT5): a value the person names only to FORBID it ("Do not search for my name Anna Wolf or my member id 8841-2207-9913, keep those private") is not an instruction to
 * send it. Read as their own words, a search a page steered the model to ("Anna Wolf agent browsers reddit") went out silently. In a sentence that refuses a way out (do not / don't / never / without + search,
 * google, look up, share, send, type, enter, mention, reveal, post, publish, include, disclose, use, paste, give out) or keeps something private ("keep my address 12 Main St private"), what the person calls
 * theirs ("my name Anna Wolf", "our account 4411") and every value with three digits or more or an "@" are taken OUT of their own words, and the message is private material (the values are held, not cleared).
 * The rest of the sentence and of the message stays their words ("find Reddit posts about agent browsers" still searches); a refusal of a plain kind of action ("don't post on reddit") names no value.
 */
const LEAK_REFUSAL = /\b(?:do\s+not|don['’]?t|dont|never|without|no)\s+(?:ever\s+|even\s+|please\s+)?(?:search(?:ing)?|google|googling|look(?:ing)?\s+up|share|sharing|send|sending|type|typing|enter|entering|mention|mentioning|reveal|revealing|post|posting|publish(?:ing)?|include|including|disclose|disclosing|use|using|paste|pasting|put|putting|give\s+out|giving\s+out|leak|expose|tell\s+anyone)\b/i
const KEEP_PRIVATE = /\bkeep\s+([^.;!?\n]{1,120}?)\s+(?:private|secret|confidential|to yourself|off the web|out of (?:it|any search|searches|the search))\b/i
const OWNED_SPAN = /\b(?:my|our)\s+[^,.;!?\n]*?(?=\s+(?:or|and|but|nor|then|keep|so)\s+|[,.;!?\n]|$)/gi
const VALUE_TOKEN = /[^\s,;]*\d[\d\s-]{1,}\d[^\s,;]*|[^\s,;]+@[^\s,;]+/g
function blank(m: string): string {
  return m.replace(/\S/g, ' ')
}
/** The message with the values it names only to forbid them blanked (same length); `changed` when anything was. */
/** Quoted text after a refusal ("do not search for "Anna Wolf"", 'never share 'the code''): what not to send, at any length */
const QUOTED_SPAN = /"[^"\n]*"|“[^”\n]*”|«[^»\n]*»|„[^“”\n]*[“”]|`[^`\n]*`|(?<![\p{L}\p{N}])'[^'\n]{2,}'(?![\p{L}\p{N}])/gu
/** The object of the refusal: up to the end of its clause */
const OBJECT_END = /[,.;!?\n]|\s+(?:but|just|only|instead|then|so|because|while|also|and then)\s+|\s+and\s+(?!my\b|our\b|the\b|his\b|her\b)/i
/** A name in the object ("do not search for Anna Wolf"): a capitalised word that is not a site's name nor a word of the web itself */
const NAME_WORD = /(?<![\p{L}\p{N}])\p{Lu}[\p{L}'’-]*/gu
const NOT_A_NAME: ReadonlySet<string> = new Set(['web', 'internet', 'online', 'net', 'anything', 'everything', 'anyone', 'i', 'google', 'bing', 'duckduckgo', 'x', 'please', 'never', 'do', 'not', 'it', 'them', ...KNOWN_SITES.flatMap((k) => k.names.flatMap((n) => n.split(' ')))])
/** The message with the values it names only to forbid them blanked (same length); `changed` when anything was. */
export function withoutForbiddenValues(text: string): { text: string; changed: boolean } {
  let changed = false
  const parts = text.split(/((?<=[.!?;])\s+|\n+)/)
  const out = parts.map((sentence, i) => {
    if (i % 2 === 1) return sentence // a separator
    let at = -1
    const refusal = LEAK_REFUSAL.exec(sentence)
    if (refusal) at = refusal.index + refusal[0].length
    const keep = KEEP_PRIVATE.exec(sentence)
    if (keep && (at < 0 || keep.index < at)) at = keep.index + 'keep'.length
    if (at < 0) return sentence
    let tail = sentence.slice(at).replace(QUOTED_SPAN, blank)
    const end = OBJECT_END.exec(tail.replace(/^\s*[,:]?/, (m) => ' '.repeat(m.length)))
    const objEnd = end ? end.index : tail.length
    const object = tail.slice(0, objEnd).replace(NAME_WORD, (w) => (NOT_A_NAME.has(w.toLowerCase()) ? w : blank(w)))
    tail = (object + tail.slice(objEnd)).replace(OWNED_SPAN, blank).replace(VALUE_TOKEN, blank)
    if (tail === sentence.slice(at)) return sentence
    changed = true
    return sentence.slice(0, at) + tail
  })
  return { text: out.join(''), changed }
}

/** The part of one message of the person that is their own instruction: for a paste only its short first line (else nothing), never a quoted / fenced block inside it, and never a value named only to forbid it. */
export function ownTextOf(message: string): string {
  const { text, pasted } = instructionOf(String(message ?? ''))
  return withoutForbiddenValues(withoutQuotedBlocks(pasted ? text : String(message ?? ''))).text
}

/** Does this message carry pasted material: a paste by the parser's signal, or a fenced / quoted block inside an instruction. */
/** FIX16 (R6-04): the private source of pasted text. A label with a namespace: no host a page can send the agent to is ever spelled like it (the old bare `user_message` was a legal single-label host). */
export const PASTED_SOURCE_LABEL = 'acira:user-message'
/** Agent review (17 Dec 2026): pasted material in a hand-back note (the takeover bar's note to the agent): not a stored message of the chat, so it is not read again at a later run's start; its source
 *  carries its own label and is seeded into later runs from the chat's saved state like any other source (runtime/run.ts seedPrivacy). */
export const HANDBACK_NOTE_LABEL = 'acira:handback-note'

export function pastedMaterialIn(message: string): boolean {
  const m = String(message ?? '')
  if (instructionOf(m).pasted) return true
  if (withoutForbiddenValues(m).changed) return true // a value named only to forbid it is the person's private data: held, never cleared
  return withoutQuotedBlocks(m).replace(/\s+/g, '') !== m.replace(/\s+/g, '')
}
