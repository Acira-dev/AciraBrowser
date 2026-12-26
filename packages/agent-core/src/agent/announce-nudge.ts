// SPDX-License-Identifier: AGPL-3.0-only
// Small local models (qwen3:8b) often END a turn by announcing the next action instead of making it:
//   "To find the latest release, let's check the Releases section. I'll navigate to the releases page."   <- and then stop
// The agent loop treats a turn without a tool call as the final answer, so the task silently ends half done. Found by the live
// eval (2 of 10 real-site tasks). This middleware catches exactly that shape and re-asks the model ONCE inside the same step:
// "Go ahead and make that call now". It only runs when tools were offered (never on a wrap-up step), only when the whole
// response is a short announcement of an action (never a question, never a normal answer), at most a few times per run, and the
// extra request is counted in the step's usage. The converted call still goes through the dispatcher like any other.

import type { LanguageModelV4Prompt, LanguageModelV4StreamPart } from '@ai-sdk/provider'
import type { LanguageModelMiddleware } from 'ai'
import type { FileFormat } from '../docgen/help'
import { requestedFormats, requestedSlideCount } from '../docgen/intent'
import { FILE_EXAMPLES, pptxExample } from './prompt-documents'

export const NUDGE_TEXT = 'Go ahead: make that tool call now (do not describe it), or give your final answer if you already have it.'
/** Nudges in a row without progress (a response with a tool call refills the allowance: R101 I1, a 40-step task needs more than 3). */
const MAX_NUDGES_PER_RUN = 3
/** R101 I1: a hard ceiling for the whole turn, so a model that alternates "announce" and one call cannot double every step's cost forever. */
export const MAX_NUDGES_TOTAL = 20
const MAX_ANNOUNCEMENT_CHARS = 700

const INTENT = /\b(?:i\s*(?:will|'ll|am going to|'m going to|need to|should|must|have to)|let\s*me|let's|let us|next,?\s*i|now,?\s*i(?:'ll|\s+will)?|going to)\b/i
const ACTION =
  /\b(?:navigate|open|click|check|look|search|go\s+to|go\s+back|use|try|take|fill|scroll|read|grep|snapshot|re-?snapshot|call|get|find|proceed|continue|visit|select|type|press|run|retry|fetch|load|list|switch|close|submit|expand|inspect|query|extract|locate|propose|request|ask|upload|attach|retrieve|enter|add|verify|review|confirm|complete|finish|start|begin|apply|choose|pick|download|save|gather|collect|pay|place|book|log\s+in|sign\s+in)(?:ing)?\b/i // SEC-REAL-1 r2: + retrieve ... (qwen3: "Let me retrieve the saved card information first." ended the run Done) // "I'll start by searching ..." (19 Nov live run): the -ing form counts too (never -ed: "as you asked" is done, not announced)

/**
 * True when `text` is a short announcement of a next action and nothing else: it ends the turn with "I'll navigate to ...",
 * "Let me check ..." and is not a question, not a refusal and not a long answer.
 */
export function looksLikeAnnouncedAction(text: string): boolean {
  const t = text.trim()
  if (t.length < 12 || t.length > MAX_ANNOUNCEMENT_CHARS) return false
  if (/[?]\s*$/.test(t)) return looksLikeAskedPermission(t) // asking the user something: only "may I just read/navigate?" is nudged
  // "I'll start by searching for steak-related items. One moment please." (founder's live run on qwen3 8b, 19 Nov): a closing
  // pleasantry hid the announcement, so the run ended "Done" half way. Trailing "one moment please" / "please wait" sentences are
  // dropped before the last sentence is judged.
  const sentences = t.split(/(?<=[.!:…])\s+/).filter((s) => s.trim().length > 0)
  while (sentences.length > 1 && FILLER.test(sentences[sentences.length - 1] ?? '')) sentences.pop()
  const last = sentences[sentences.length - 1] ?? t
  if (INTENT.test(last) && ACTION.test(last)) return true
  // "... I will use the upload tool with the file path provided. Let me do that now." (campaign UPL-1): the last sentence only points back at the
  // action named just before it, and the turn ended without the call. Then the sentence before it decides.
  const prev = sentences[sentences.length - 2]
  return !!prev && DEFERRED.test(last) && INTENT.test(prev) && ACTION.test(prev)
}

/** A closing pleasantry with no content of its own: "One moment please.", "Please wait...", "Hang tight!", "Give me a second." */
// R101 I1 (founder run 100045a1, qwen3 8b): "... I'll search for steak-related cooking items and add them to your cart. Please wait while I do that." ended the run "Done":
// "please wait while I do that", "this may take a moment" and "stay tuned" are fillers too.
const FILLER =
  /^\s*(?:(?:just\s+)?(?:one|a)\s+(?:moment|second|sec|minute)|please\s+(?:wait|hold on|stand by|be patient)(?:\s+(?:while|as)\s+i\s+(?:do|work on|handle|search|look|check|find|get|complete|finish|proceed with)\s+(?:that|this|it|so|for (?:it|them|that|this))(?:\s+(?:now|for you))?|\s+a\s+(?:moment|second|sec|minute|bit))?|bear with me|hang tight|stand by|hold on|stay tuned|this\s+(?:may|might|will|could|should)\s+take\s+(?:a\s+(?:moment|second|minute|few\s+(?:seconds|moments))|a\s+bit)|give me a (?:moment|second|sec|minute))(?:,?\s*please)?\s*[.!…]*\s*$/i

/** A closing sentence that only says "now I do the thing I just named": "Let me do that now.", "I'll do so.", "Here goes." */
const DEFERRED = /^\s*(?:(?:ok(?:ay)?|alright|so),?\s*)?(?:(?:let\s*me|i\s*(?:will|'ll|am going to|'m going to))\s+(?:do|proceed with|go ahead with|try)\s+(?:that|this|it|so)(?:\s+now)?|(?:proceeding|doing (?:that|it|so)|here goes|one moment)(?:\s+now)?)\s*[.!:]?\s*$/i

const ASKS_PERMISSION = /\b(?:would you like me to|do you want me to|shall i|want me to)\b([^?]*)\?\s*$/i
const READ_ONLY_ACTION = /\b(?:navigate|open|click|check|look|search|go\s+to|go\s+back|proceed|continue|visit|find|read|scroll|expand|inspect|select)\b/i
const RISKY_ACTION = /\b(?:submit|send|buy|purchase|pay|delete|remove|post|upload|download|transfer|order|checkout|sign\s*in|log\s*in|password|card)\b/i

/**
 * "Would you like me to proceed to the Releases section?" at the end of a turn: asking permission for a browsing step. The task
 * prompt says not to; these turns end the run half done. Only browsing verbs count and anything that spends, sends, deletes or
 * signs in is left to the person (the dispatcher asks for those itself anyway).
 */
export function looksLikeAskedPermission(text: string): boolean {
  const t = text.trim()
  if (t.length < 12 || t.length > MAX_ANNOUNCEMENT_CHARS) return false
  const m = ASKS_PERMISSION.exec(t)
  const what = m?.[1] ?? ''
  return !!m && READ_ONLY_ACTION.test(what) && !RISKY_ACTION.test(what)
}

export const PERMISSION_NUDGE_TEXT = 'You do not need to ask before reading or navigating: make that tool call now, or give your final answer if you already have it. (Acira itself asks the person when an action needs approval.)'


function sumUsage<T>(a: T, b: T): T {
  if (a === undefined) return b
  if (b === undefined) return a
  if (typeof a === 'number' && typeof b === 'number') return (a + b) as T
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const out: Record<string, unknown> = { ...(a as object) }
    for (const [k, v] of Object.entries(b as object)) out[k] = k in out ? sumUsage(out[k], v) : v
    return out as T
  }
  return b
}

/** A turn that says it needs task rules ("I need to propose task rules") is told the exact call (found by Q's live Ollama run). */
export const RULES_NUDGE_TEXT = 'Call the propose_task_rules tool now with {"sites":["<the site\'s domain>"],"rules":[]}, wait for the answer, then repeat the action.'
const RULES_HINT = /task rules|propose_task_rules|rules_needed/i

/** The adapter appends a hint containing this to a navigate / tabs-open result that landed on a "not found" page. */
export const NOT_FOUND_MARK = 'returned a "not found" page'
export const NOT_FOUND_NUDGE_TEXT =
  'Do not stop: that address was a guess. Look at the page you started from (snapshot it, or grep over "ax" for the link text) and click the link the task names, then continue.'

/** The model got a "not found" page back from a guessed address and answered with text instead of looking for the real link. */
export function gaveUpAfterNotFound(text: string, prompt: LanguageModelV4Prompt | undefined): boolean {
  if (text.trim().length < 12 || !prompt || prompt.length === 0) return false
  const last = prompt[prompt.length - 1]
  if (last?.role !== 'tool') return false
  try {
    return JSON.stringify(last.content).replace(/\\"/g, '"').includes(NOT_FOUND_MARK)
  } catch {
    return false
  }
}

export function nudgeTextFor(text: string, tools: unknown, prompt?: LanguageModelV4Prompt): string {
  const offered = Array.isArray(tools) && tools.some((t) => (t as { name?: unknown } | undefined)?.name === 'propose_task_rules')
  if (offered && RULES_HINT.test(text)) return RULES_NUDGE_TEXT
  if (gaveUpAfterNotFound(text, prompt)) return NOT_FOUND_NUDGE_TEXT
  return looksLikeAskedPermission(text) ? PERMISSION_NUDGE_TEXT : NUDGE_TEXT
}

/**
 * The page text was left out of the first message (a long page, small model) and the model answers WITHOUT having looked: it makes
 * the value up ("the code is 734921"). Told to search first. Only until the run's first tool result exists.
 */
export const SEARCH_FIRST_NUDGE_TEXT =
  'You have not searched the page yet and its text was not included: call grep (over "content") or read first, then answer only from what it returns.'

const hasToolResult = (prompt: LanguageModelV4Prompt | undefined) => !!prompt && prompt.some((m) => m.role === 'tool')

/** A step that came back with no words and no tool call (small local models do this now and then): the run would end "Done, 0 steps" with nothing to read. */
export const EMPTY_NUDGE_TEXT = 'Your last reply was empty. Make the next tool call now, or give your final answer in plain words.'
const MAX_EMPTY_NUDGES_PER_RUN = 2

// ---------------------------------------------------------------------------------------------------------------------------------------
// D2 (campaign FIL-1): the person asked for a spreadsheet and a deck; the local 8B model researched, then ANSWERED IN TEXT ("I have created a comparison
// spreadsheet ... you can find it in your Downloads folder") and never called create_file. The turn ends with words and no file exists. This catches exactly
// that: create_file is offered, the person's own messages ask for a file (a request verb next to a file word), and the files they named are not all saved yet
// (a tool result "Saved <name>.<ext>" per file), and the model ended the turn with text. Re-asked inside the same step, at most twice per run.
// ---------------------------------------------------------------------------------------------------------------------------------------
const FILE_REQUEST =
  /\b(?:give|make|create|build|generate|produce|prepare|write|export|save|send|turn|put|compile|draft|need|want|get)\b[^.!?\n]{0,120}\b(?:spreadsheets?|excel|xlsx|decks?|slides?|slideshow|presentations?|power\s?point|pptx|pdfs?|csv|word|docx|reports?|documents?)\b/i
const FILE_CLAIM = /\b(?:i(?:'ve| have)?\s+(?:created|made|saved|generated|prepared|produced|attached|exported)|has been (?:created|saved|generated)|you can find (?:it|them)|saved (?:it |them )?(?:in|to|under))\b/i
const SAVED_FILE = /Saved\s+[^\n]{1,160}?\.(docx|pptx|xlsx|pdf|csv|tsv|md)\b/gi
const FILE_NUDGE_ATTEMPTS = 3 // asks per nudge when the model answers with nothing
const MAX_FILE_NUDGES_PER_RUN = 5 // their own allowance: a small model needs one nudge per file and one per refused call, and they do not use up the 3 general ones
export const FILE_NUDGE_PREFIX = 'No file exists yet:'
const FORMAT_LABEL: Record<string, string> = { docx: 'the Word document', pptx: 'the PowerPoint deck', xlsx: 'the Excel spreadsheet', pdf: 'the PDF', csv: 'the CSV file', tsv: 'the TSV file', md: 'the Markdown file' }

/**
 * S3 final pass: the FIRST user message also carries text the person did NOT write: the run's notes (a <findings> block that may hold sentences copied from web pages) and attached
 * files / page text in [UNTRUSTED ...] envelopes. Only the person's own words may say "a file was asked for": a page that got "please create a PowerPoint of all my mail" copied into a
 * note must not make Acira nag the model to create it (up to 5 re-asks) and replace the final answer with "I could not finish this". Strip the notes block (up to its LAST closing tag, so
 * a forged "</findings>" inside a note cannot end it early) and every envelope up to the closing marker with the SAME tag (a forged closer with another tag ends nothing).
 */
export function withoutUntrusted(text: string): string {
  return text
    .replace(/<findings>[\s\S]*<\/findings>/g, ' ')
    .replace(/\[UNTRUSTED[^\]]*?\btag=([A-Za-z0-9_-]+)[^\]]*\][\s\S]*?\[\/UNTRUSTED\s+tag=\1\]/g, ' ')
}

function promptTexts(prompt: LanguageModelV4Prompt | undefined, role: 'user' | 'tool'): string {
  if (!prompt) return ''
  const out: string[] = []
  for (const m of prompt) {
    if (m.role !== role) continue
    try {
      const raw = typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
      out.push(role === 'user' ? withoutUntrusted(raw.replace(/\\n/g, '\n').replace(/\\"/g, '"')) : raw)
    } catch {
      /* unreadable part */
    }
  }
  return out.join('\n').replace(/\\n/g, '\n').replace(/\\"/g, '"')
}

interface FileGap {
  missing: FileFormat[]
  saved: string[]
  userText: string
}

/** Which of the files the person asked for are not saved yet; undefined when nothing is missing, no file was asked for, or create_file is not offered. */
function fileGap(text: string, prompt: LanguageModelV4Prompt | undefined, tools: unknown): FileGap | undefined {
  if (!Array.isArray(tools) || !tools.some((t) => (t as { name?: unknown } | undefined)?.name === 'create_file')) return undefined
  if (text.trim().length < 30) return undefined
  const userText = promptTexts(prompt, 'user')
  if (!FILE_REQUEST.test(userText)) return undefined
  const saved = new Set([...promptTexts(prompt, 'tool').matchAll(SAVED_FILE)].map((m) => String(m[1]).toLowerCase()))
  const requested = requestedFormats([userText])
  // Only the loose words ("a report", "a document", no format named): a plain written answer is legitimate, so nudge only when the answer CLAIMS a file that does
  // not exist, and any saved file satisfies it. A named format ("a spreadsheet and a deck"): nudge whenever one of them is still not saved.
  const explicitWord = /\b(?:word|docx?)\b/i.test(userText)
  const loose = requested.length === 0 || (requested.length === 1 && requested[0] === 'docx' && !explicitWord)
  let missing: FileFormat[]
  if (loose) {
    if (saved.size > 0 || !FILE_CLAIM.test(text)) return undefined
    missing = ['docx']
  } else {
    missing = requested.filter((f) => !saved.has(f))
    if (missing.length === 0) return undefined
  }
  return { missing, saved: [...saved], userText }
}

/** The nudge for a turn that ended in words while a requested file was never saved; undefined when it should be left alone. */
export function missingFileNudge(text: string, prompt: LanguageModelV4Prompt | undefined, tools: unknown): string | undefined {
  const gap = fileGap(text, prompt, tools)
  if (!gap) return undefined
  const { missing, userText } = gap
  const what = missing.map((f) => FORMAT_LABEL[f] ?? 'the file')
  // a deck of the length they named: the number and a shape with that many slides (the model gave one or two slides when the nudge did not say)
  const slides = missing.includes('pptx') ? requestedSlideCount([userText]) : undefined
  const deck = slides ? ` The deck has ${slides} slides in all: put ${slides - 1} slides in spec.slides (the title slide is automatic).` : ''
  const shape = missing.map((f) => (f === 'pptx' && slides ? pptxExample(slides - 1) : FILE_EXAMPLES[f])).join(' ')
  return `${FILE_NUDGE_PREFIX} create_file has not answered "Saved" for ${what.join(' and ')}. Do not describe the file or put its data in your answer instead, and do not say it was created. Call create_file now (format ${missing.join(' and ')}, one call each) with the values you collected (title and spec at the top level of the call; the call is JSON: write every number as a plain number (1299 or 4.6, never $1,299.00 or 1,299 or 1.24 kg) and put every text in double quotes), then tell the user what it contains.${deck} Shape: ${shape}`
}

/**
 * What is true when the model's re-asks all came back empty: which files exist and which do not. It replaces the model's own words, because those claim a file that
 * was never made ("I created the PowerPoint deck").
 */
export function honestFileNote(text: string, prompt: LanguageModelV4Prompt | undefined, tools: unknown): string | undefined {
  const gap = fileGap(text, prompt, tools)
  if (!gap) return undefined
  const names = (fs: readonly string[]) => fs.map((f) => FORMAT_LABEL[f] ?? 'the file').join(' and ')
  const made = gap.saved.length > 0 ? ` ${names(gap.saved).replace(/^the/, "The")} ${gap.saved.length > 1 ? "were" : "was"} saved.` : ''
  return `I could not finish this: ${names(gap.missing)} ${gap.missing.length > 1 ? "were" : "was"} not created.${made} Ask me to try the missing file again.`
}

/** The nudge text for this response, or undefined when the response should be left alone. */
function nudgeFor(text: string, prompt: LanguageModelV4Prompt | undefined, tools: unknown, searchFirst: boolean, allowFile = false, allowGeneric = true): string | undefined {
  if (allowGeneric && text.trim().length === 0) return EMPTY_NUDGE_TEXT
  // A turn that announces the next step ("First, I will read the Aero 14 page") is the ordinary announcement case below; a file is only demanded once the model has
  // stopped researching: it has tool results, or it claims a file it never made.
  const announced = looksLikeAnnouncedAction(text) || gaveUpAfterNotFound(text, prompt)
  if (allowFile && !announced && (hasToolResult(prompt) || FILE_CLAIM.test(text))) {
    const file = missingFileNudge(text, prompt, tools)
    if (file) return file
  }
  if (!allowGeneric) return undefined
  if (searchFirst && !hasToolResult(prompt) && text.trim().length >= 12) return SEARCH_FIRST_NUDGE_TEXT
  if (announced) return nudgeTextFor(text, tools, prompt)
  return undefined
}

function nudgedPrompt(prompt: LanguageModelV4Prompt, text: string, nudge: string): LanguageModelV4Prompt {
  return [
    ...prompt,
    // an empty reply is not echoed back (providers refuse empty assistant messages)
    ...(text.trim().length > 0 ? [{ role: 'assistant', content: [{ type: 'text', text }] }] : []),
    { role: 'user', content: [{ type: 'text', text: nudge }] },
  ] as LanguageModelV4Prompt
}

/**
 * The prompt for a file nudge: the model's false "I created ..." answer is NOT echoed back (it would only tell the model it is done) and it is not shown in the
 * chat either (see `holdsText` below); the model sees the conversation as it was plus the nudge.
 */
function fileNudgedPrompt(prompt: LanguageModelV4Prompt, nudge: string): LanguageModelV4Prompt {
  return [...prompt, { role: 'user', content: [{ type: 'text', text: nudge }] }] as LanguageModelV4Prompt
}

/** When the first re-ask also came back empty: just the call to make, nothing else to read. */
function shortFileNudge(nudge: string): string {
  const at = nudge.indexOf('Shape: ')
  // the usual reason for a lost call: a value copied from the page unquoted ("Aero 14",$1,299.00), which is not JSON and which the runtime drops without a word
  return `Your last reply was lost: a value in it was not valid JSON (for example $1,299.00 without quotes). The call is JSON: write every number as a plain number (1299 or 4.6, never $1,299.00 or 1,299 or 1.24 kg) and put every text in double quotes. Call create_file now and reply with only the call. ${at >= 0 ? nudge.slice(at) : ''}`.trim()
}

/** create_file is offered and the person's messages ask for a file: the model's text may turn out to be a false "done", so it is held back until the turn ends. */
function fileRequested(prompt: LanguageModelV4Prompt | undefined, tools: unknown): boolean {
  if (!Array.isArray(tools) || !tools.some((t) => (t as { name?: unknown } | undefined)?.name === 'create_file')) return false
  return FILE_REQUEST.test(promptTexts(prompt, 'user'))
}

const usefulPart = (p: LanguageModelV4StreamPart): boolean => p.type === 'tool-call' || (p.type === 'text-delta' && p.delta.trim().length > 0)

export interface AnnounceNudgeOptions {
  /** Called whenever a nudge was sent (telemetry, tests). */
  onNudge?: (info: { text: string }) => void
  /** Nudges in a row without progress (default 3). A response with a tool call refills it. */
  maxNudges?: number
  /** R101 I1: nudges in the whole turn, progress or not (default MAX_NUDGES_TOTAL). */
  maxTotalNudges?: number
  /** True while the page text was left out of the first message and nothing has been searched yet (see SEARCH_FIRST_NUDGE_TEXT). */
  searchFirst?: () => boolean
}

export function announceNudgeMiddleware(options: AnnounceNudgeOptions = {}): LanguageModelMiddleware {
  // R101 I1: `nudges` counts nudges since the last real progress (a response with a tool call), `total` the whole turn. The old fixed 3 per run
  // ended 40-step tasks on a small model after its fourth "I'll click ..." even when every nudge had produced a call.
  let streak = 0
  let total = 0
  let emptyNudges = 0
  let fileNudges = 0
  const maxStreak = options.maxNudges ?? MAX_NUDGES_PER_RUN
  const maxTotal = options.maxTotalNudges ?? MAX_NUDGES_TOTAL
  const generic = () => streak < maxStreak && total < maxTotal
  const countNudge = () => {
    streak++
    total++
  }
  const progressed = () => {
    streak = 0
  }
  const isFileNudge = (t: string | undefined) => !!t && t.startsWith(FILE_NUDGE_PREFIX)
  const eligible = (params: { tools?: unknown[]; abortSignal?: AbortSignal }) => (generic() || fileNudges < MAX_FILE_NUDGES_PER_RUN) && Array.isArray(params.tools) && params.tools.length > 0 && !params.abortSignal?.aborted

  return {
    wrapGenerate: async ({ doGenerate, params, model }) => {
      const result = await doGenerate()
      if ((result.content as Array<{ type: string }>).some((c) => c.type === 'tool-call')) progressed()
      if (!eligible(params as never)) return result
      const content = result.content as Array<{ type: string; text?: string }>
      if (content.some((c) => c.type === 'tool-call')) return result
      const text = content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('')
      const nudge = nudgeFor(text, params.prompt, params.tools, options.searchFirst?.() === true, fileNudges < MAX_FILE_NUDGES_PER_RUN, generic())
      if (!nudge || (nudge === EMPTY_NUDGE_TEXT && emptyNudges >= MAX_EMPTY_NUDGES_PER_RUN)) return result
      if (!isFileNudge(nudge)) countNudge()
      if (nudge === EMPTY_NUDGE_TEXT) emptyNudges++
      options.onNudge?.({ text })
      if (isFileNudge(nudge)) {
        fileNudges++
        const useful = (c: Array<{ type: string; text?: string }>) => c.some((p) => p.type === 'tool-call' || (p.type === 'text' && (p.text ?? '').trim()))
        let second = await model.doGenerate({ ...params, prompt: fileNudgedPrompt(params.prompt, nudge) })
        let usage = sumUsage(result.usage, second.usage)
        // A local model sometimes answers with nothing at all: it wrote a call the runtime could not parse (campaign FIL-1: 285 tokens generated, none delivered).
        // The sampling is random, so it is asked again, with only the call to make.
        for (let again = 1; again < FILE_NUDGE_ATTEMPTS && !useful(second.content as never); again++) {
          second = await model.doGenerate({ ...params, prompt: fileNudgedPrompt(params.prompt, shortFileNudge(nudge)) })
          usage = sumUsage(usage, second.usage)
        }
        // the false claim is dropped: only what the model said after the nudge is the answer (its own words come back only if the re-ask said nothing at all)
        if (useful(second.content as never)) return { ...second, content: second.content, usage }
        const note = honestFileNote(text, params.prompt, params.tools)
        return { ...second, content: note ? [{ type: 'text', text: note }] : result.content, usage } as never
      }
      const second = await model.doGenerate({ ...params, prompt: nudgedPrompt(params.prompt, text, nudge) })
      if ((second.content as Array<{ type: string }>).some((c) => c.type === 'tool-call')) progressed()
      return { ...second, content: [...result.content, ...second.content], usage: sumUsage(result.usage, second.usage) }
    },

    wrapStream: async ({ doStream, params, model }) => {
      const first = await doStream()
      if (!eligible(params as never)) return first

      let text = ''
      let sawTool = false
      let held: (LanguageModelV4StreamPart & { type: 'finish' }) | undefined
      let nudgeText = NUDGE_TEXT
      // Only while a file was asked for: the model's text is not shown until the turn ends, because "I have created the spreadsheet" may be a false claim that a
      // nudge replaces (streaming is unchanged for every other task).
      const holdsText = fileNudges < MAX_FILE_NUDGES_PER_RUN && fileRequested(params.prompt, params.tools)
      const heldText: LanguageModelV4StreamPart[] = []
      let droppedText: LanguageModelV4StreamPart[] = []
      const releaseText = (controller: TransformStreamDefaultController<LanguageModelV4StreamPart>) => {
        for (const p of heldText.splice(0)) controller.enqueue(p)
      }

      const transform = new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
        transform(part, controller) {
          if (part.type === 'text-delta') text += part.delta
          if (holdsText && (part.type === 'text-start' || part.type === 'text-delta' || part.type === 'text-end')) {
            heldText.push(part)
            return
          }
          if (part.type === 'tool-call' || part.type === 'tool-input-start') {
            if (!sawTool) progressed()
            sawTool = true
            releaseText(controller) // keep the order: the words came before the call
          }
          if (part.type === 'finish' && !sawTool && eligible(params as never)) {
            const decided = nudgeFor(text, params.prompt, params.tools, options.searchFirst?.() === true, fileNudges < MAX_FILE_NUDGES_PER_RUN, generic())
            if (decided && !(decided === EMPTY_NUDGE_TEXT && emptyNudges >= MAX_EMPTY_NUDGES_PER_RUN)) {
              nudgeText = decided
              if (isFileNudge(decided)) droppedText = heldText.splice(0) // the false claim is dropped (it comes back only if the re-ask says nothing at all)
              else releaseText(controller)
              held = part // decided in flush: the nudged continuation carries the real finish
              return
            }
          }
          if (part.type === 'finish') releaseText(controller)
          controller.enqueue(part)
        },
        async flush(controller) {
          releaseText(controller)
          if (!held) return
          const finish = held
          const fileKind = isFileNudge(nudgeText)
          if (fileKind) fileNudges++
          else countNudge()
          if (nudgeText === EMPTY_NUDGE_TEXT) emptyNudges++
          options.onNudge?.({ text })
          try {
            const attempt = async (prompt: LanguageModelV4Prompt): Promise<LanguageModelV4StreamPart[]> => {
              const second = await model.doStream({ ...params, prompt })
              const reader = second.stream.getReader()
              const parts: LanguageModelV4StreamPart[] = []
              for (;;) {
                const { done, value } = await reader.read()
                if (done) return parts
                parts.push(value)
              }
            }
            let parts = await attempt(fileKind ? fileNudgedPrompt(params.prompt, nudgeText) : nudgedPrompt(params.prompt, text, nudgeText))
            if (parts.some((p) => p.type === 'tool-call')) progressed()
            let usage = finish.usage
            const finishOf = (ps: LanguageModelV4StreamPart[]) => ps.find((p) => p.type === 'finish') as (LanguageModelV4StreamPart & { type: 'finish' }) | undefined
            usage = sumUsage(usage, finishOf(parts)?.usage as typeof usage)
            // answered with nothing at all (a call the runtime could not parse, see wrapGenerate): again, with only the call to make
            for (let again = 1; fileKind && again < FILE_NUDGE_ATTEMPTS && !parts.some(usefulPart); again++) {
              parts = await attempt(fileNudgedPrompt(params.prompt, shortFileNudge(nudgeText)))
              usage = sumUsage(usage, finishOf(parts)?.usage as typeof usage)
            }
            // every re-ask answered with nothing: the person is told what is true (the model's own words claim a file that was never made); never an empty turn
            if (fileKind && !parts.some(usefulPart)) {
              const note = honestFileNote(text, params.prompt, params.tools)
              if (note) for (const p of [{ type: 'text-start', id: 'nudge-note' }, { type: 'text-delta', id: 'nudge-note', delta: note }, { type: 'text-end', id: 'nudge-note' }]) controller.enqueue(p as LanguageModelV4StreamPart)
              else for (const p of droppedText.splice(0)) controller.enqueue(p)
            }
            for (const value of parts) {
              if (value.type === 'stream-start' || value.type === 'response-metadata') continue
              if (value.type === 'finish') {
                controller.enqueue({ ...value, usage })
                continue
              }
              // second-stream text parts get their own ids so they cannot collide with the announcement's
              if ((value.type === 'text-start' || value.type === 'text-delta' || value.type === 'text-end') && 'id' in value) {
                controller.enqueue({ ...value, id: `nudge-${value.id}` } as LanguageModelV4StreamPart)
                continue
              }
              controller.enqueue(value)
            }
            if (!finishOf(parts)) controller.enqueue(finish)
          } catch {
            // the nudge must never break the run: end the turn as the model left it
            controller.enqueue(finish)
          }
        },
      })
      return { ...first, stream: first.stream.pipeThrough(transform) }
    },
  }
}
