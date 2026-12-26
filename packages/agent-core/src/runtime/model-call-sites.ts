// SPDX-License-Identifier: AGPL-3.0-only
// R101 SEC-L1 (hole 3 of "content stays on this computer"): EVERY place that builds a model request, and how it is held to the rule. Page content may reach a model that is not on this
// computer only after the person's per-site OK (runtime/content-gate.ts); a task that holds pages of such a site is never handed to one (providers/fallback.ts `allow`, the helpers,
// the turn-start check, the hosted agents, the investigators, "Tidy memories"). A new call site that nobody registered here is a place where task text could leave unfiltered, so
// test/runtime/model-call-sites.test.ts (a static scan of src/) FAILS until its row is added with the gate that holds it, and each row's `proof` strings must exist in the code.
//
// The scan counts calls of these entry points per file (comments stripped). To add a call site: add the call, add or raise the row below, name the gate, and put a string of the
// code that enforces it in `proof` (the test checks the string is in the named file).

export type ModelGate =
  /** The model comes from the per-task chain: `allow` filter (mayTakeOver), keepHelperHere, the turn-start check and the dispatcher's content gate for everything it reads. */
  | 'task_filter'
  /** Gated by a dedicated rule that runs before the request is built (named in `proof`). */
  | 'own_gate'
  /** The request holds only the person's own words or a fixed sentence: there is no page content in it. */
  | 'person_text'
  | 'fixed_text'
  /** Builds a model object (no request yet): the request is made by a caller that has its own row. */
  | 'builder'
  /** Defined here, wired nowhere in the product (the row says what to do when it is wired). */
  | 'unwired'

export interface ModelCallRow {
  /** Path under src/. */
  file: string
  /** Which entry point (an id of ENTRY_POINTS in the test). */
  entry: string
  /** How many calls of the entry point the file has. */
  count: number
  /** What text the request carries. */
  sends: string
  gate: ModelGate
  /** [file under src/, string] pairs that must exist: the code that holds the rule. */
  proof: ReadonlyArray<readonly [string, string]>
}

/** Entry points the scan looks for: id -> regular expression (source) applied to code with comments removed. */
export const ENTRY_POINTS: Readonly<Record<string, string>> = {
  generateStructured: String.raw`(?<!function )\bgenerateStructured\(`,
  generateText: String.raw`\bgenerateText\(`,
  streamText: String.raw`\bstreamText\(`,
  toolLoopAgent: String.raw`new ToolLoopAgent\(`,
  createAciraAgent: String.raw`(?:\.|\breturn )createAciraAgent\(`,
  createLanguageModel: String.raw`(?<!function )\bcreateLanguageModel\(`,
  createPresetModel: String.raw`(?<!function )\bcreatePresetModel\(`,
  providersModels: String.raw`\b(?:providers|deps)\.models\(`,
  resolveModel: String.raw`(?<!function )\bresolveModel(?:Chain)?\(`,
  acpPrompt: String.raw`\b(?:session|client)\.prompt\(`,
}

export const MODEL_CALL_SITES: ReadonlyArray<ModelCallRow> = [
  // ---- the agent loop and its helpers: the person's task. Page content reaches them only through tool results (dispatcher stage j: content gate) ----
  {
    file: 'runtime/run-manager.ts', entry: 'createAciraAgent', count: 1,
    sends: "the lead's conversation: the person's words, the history of the chat, tool results (page content after the content gate), notes and memories (labelled)",
    gate: 'task_filter',
    proof: [['runtime/run-manager.ts', 'guardHeldHistory'], ['runtime/run-manager.ts', 'mayTakeOver'], ['runtime/run-manager.ts', 'mayShowToLead'], ['runtime/dispatcher.ts', 'gateContent']],
  },
  {
    file: 'runtime/workers.ts', entry: 'createAciraAgent', count: 2,
    sends: "a helper's brief (written by the lead) and its tool results (page content after the content gate)",
    gate: 'task_filter',
    proof: [['runtime/run-manager.ts', 'keepHelperHere'], ['runtime/workers.ts', 'gateResult'], ['runtime/dispatcher.ts', 'gateDerived']],
  },
  {
    file: 'runtime/run-manager.ts', entry: 'providersModels', count: 2,
    sends: 'resolves the model of the task (modelFor, helperModelFor); no text',
    gate: 'task_filter',
    proof: [['runtime/run-manager.ts', 'allow: (c) => this.mayTakeOver(run, c.provider)']],
  },
  {
    // EXEC1: the engine's page extraction (extract / collect_pages): ONE tool-less request per page with the page text exactly as the read tool handed it to the model (the dispatcher's
    // content gate has already run for this task and worker); the model is the helper model, which keepHelperHere moves to this computer when the task holds a site that stays there.
    file: 'runtime/run-manager.ts', entry: 'generateStructured', count: 1,
    sends: 'the instruction, the field list and ONE page read through the dispatcher (scrubbed, untrusted envelope); no tools',
    gate: 'task_filter',
    proof: [['runtime/run-manager.ts', 'keepHelperHere'], ['runtime/extract-tools.ts', "tool: 'read'"], ['runtime/dispatcher.ts', 'gateContent']],
  },
  {
    file: 'runtime/run-manager.ts', entry: 'resolveModel', count: 1,
    sends: 'resolves the model when no chain service exists (tests, legacy shell); no text',
    gate: 'task_filter',
    proof: [['runtime/run-manager.ts', 'guardHeldHistory']],
  },
  {
    file: 'agent/create-agent.ts', entry: 'toolLoopAgent', count: 1,
    sends: 'the loop itself (every request of createAciraAgent)',
    gate: 'task_filter',
    proof: [['agent/create-agent.ts', 'findings']],
  },
  {
    file: 'agent/create-agent.ts', entry: 'createAciraAgent', count: 1,
    sends: 'createChatAgent: a plain Q&A agent without tools; wired nowhere in the product (export only)',
    gate: 'unwired',
    proof: [['agent/create-agent.ts', 'export function createChatAgent']],
  },
  // ---- the model chain ----
  {
    file: 'core/providers-service.ts', entry: 'createLanguageModel', count: 2,
    sends: 'builds the model object (no text yet)',
    gate: 'builder',
    proof: [['providers/fallback.ts', 'allow']],
  },
  {
    file: 'core/providers-service.ts', entry: 'resolveModel', count: 1,
    sends: 'builds the fallback chain (resolveModelChain); the per-task `allow` filter comes from run-manager',
    gate: 'task_filter',
    proof: [['providers/fallback.ts', 'onRefused']],
  },
  {
    file: 'providers/resolve.ts', entry: 'createLanguageModel', count: 2,
    sends: 'builds the model object of resolveModel / resolveModelChain by default (no text)',
    gate: 'builder',
    proof: [['providers/resolve.ts', 'resolveModelChain']],
  },
  {
    file: 'providers/factory.ts', entry: 'createPresetModel', count: 1,
    sends: 'builds the model object of a preset provider (no text)',
    gate: 'builder',
    proof: [['providers/factory.ts', 'createLanguageModel']],
  },
  {
    file: 'providers/fallback.ts', entry: 'createLanguageModel', count: 1,
    sends: 'builds the candidate model object at the moment of a switch, after `allow`',
    gate: 'builder',
    proof: [['providers/fallback.ts', 'ChainRefusedError']],
  },
  {
    file: 'providers/preset-service.ts', entry: 'createLanguageModel', count: 1,
    sends: 'builds a model object for the connect screens (no text)',
    gate: 'builder',
    proof: [['providers/preset-service.ts', 'export function modelFor']],
  },
  // ---- one-shot structured calls (no tools) ----
  {
    file: 'agent/structured.ts', entry: 'generateText', count: 1,
    sends: 'the single request of generateStructured (callers below)',
    gate: 'own_gate',
    proof: [['agent/structured.ts', 'export async function generateStructured']],
  },
  {
    file: 'agent/structured.ts', entry: 'resolveModel', count: 1,
    sends: 'resolves the model of a structured call by role; no text',
    gate: 'own_gate',
    proof: [['agent/structured.ts', 'resolveModel(role, request.resolver)']],
  },
  {
    file: 'compose.ts', entry: 'generateStructured', count: 1,
    sends: '"Tidy memories": the text of the person\'s clean notes (never a note written from a site that stays on this computer unless the model is on this computer)',
    gate: 'own_gate',
    proof: [['compose.ts', 'modelMaySee'], ['memory/tidy.ts', 'mayShare'], ['memory/service.ts', 'localSites']],
  },
  {
    // R101 CARD (layer B): the AI's own check of what else a task needs, next to the plan card. The request is the person's own typed task and the NAMES of the sites in it, nothing else.
    file: 'compose.ts', entry: 'generateStructured', count: 1,
    sends: 'the plan card\'s AI check: the sentence the person typed and the names of the websites in it (never a page, a tool result, a note or a file)',
    gate: 'person_text',
    proof: [['compose.ts', 'aiCheckPrompt(task, sites)'], ['policy/ai-check.ts', 'The person typed']],
  },
  {
    // R101 BTWORDS: Backtest "Describe the change in your own words". The request is the person's own sentence, the closed list of kinds of action and the website names of the chosen sessions.
    file: 'compose.ts', entry: 'generateStructured', count: 1,
    sends: 'the Backtest page\'s draft from words: the sentence the person typed, the kinds of action and the website names of the chosen sessions (never a page, a recorded step, a tool result, a note or a file)',
    gate: 'person_text',
    proof: [['compose.ts', 'createDraftFromWords'], ['audit/draft-from-words.ts', 'The person typed']],
  },
  {
    file: 'compose.ts', entry: 'providersModels', count: 6,
    sends: 'resolves the model for the runtime (deps.models), for "Tidy memories" (twice: the model and the filter), for the plan card\'s AI check and for the Backtest draft from words (twice: availability and the call); no text',
    gate: 'own_gate',
    proof: [['compose.ts', 'modelMaySee']],
  },
  {
    file: 'quarantine/structured-adapter.ts', entry: 'generateStructured', count: 1,
    sends: 'the safety check\'s investigators: one frozen snapshot (page slices, the person\'s words, the action\'s typed text and destination)',
    gate: 'own_gate',
    proof: [['quarantine/gate.ts', 'contentStaysLocal'], ['compose.ts', 'holdsContentLocal'], ['runtime/content-gate.ts', 'contentBlocked']],
  },
  {
    file: 'policy/rule-nl-model.ts', entry: 'generateStructured', count: 0,
    sends: 'the person\'s own sentence about a rule (createStructuredRuleProposer takes the caller as an argument; compose does not wire it today)',
    gate: 'unwired',
    proof: [['policy/rule-nl-model.ts', 'createStructuredRuleProposer']],
  },
  // ---- connection test ----
  {
    file: 'providers/test-connection.ts', entry: 'createLanguageModel', count: 1,
    sends: 'builds the model for the connection test',
    gate: 'builder',
    proof: [['providers/test-connection.ts', 'generateText']],
  },
  {
    file: 'providers/test-connection.ts', entry: 'generateText', count: 1,
    sends: 'one fixed word ("ping"-style) to see that the key works: no task text, no page content',
    gate: 'fixed_text',
    proof: [['providers/test-connection.ts', 'testConnection']],
  },
  // ---- hosted coding agents (ACP): their own model, in their own cloud ----
  {
    file: 'acp/host.ts', entry: 'acpPrompt', count: 2,
    sends: "the person's words and, in a follow-up, the earlier turns of the chat as labelled data (omitted when the chat holds pages of a site that stays on this computer), and the notes the person saved as labelled data (never one written from a site that stays on this computer: a hosted agent is not on it; off when notes are off for the chat); pages the agent reads itself pass the content gate (reader = cloud). The second call is the transport behind the first.",
    gate: 'own_gate',
    proof: [['acp/host.ts', 'earlierSent'], ['acp/host.ts', 'memoryNotes'], ['compose.ts', 'platform.memory.memoryForPrompt'], ['runtime/run-manager.ts', 'contentLabelsOf'], ['runtime/dispatcher.ts', 'gateContent']],
  },
]
