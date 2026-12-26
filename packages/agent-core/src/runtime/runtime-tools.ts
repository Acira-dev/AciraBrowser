// SPDX-License-Identifier: AGPL-3.0-only
// The runtime's own model-facing tools: set_progress, request_user_help, run_parallel. They are ordinary AciraTools:
// they pass through the dispatcher like any other call (meta facts, no tab), so budgets, Stop, the ledger and the
// step log apply to them too.

import { z } from 'zod'
import type { AciraTool, ActionFacts, TabId, ToolContext, ToolResult } from '../contracts'
import type { Ledger } from './ledger'
import type { Run } from './run'
import type { LedgerItem, TaskLedger } from './task-ledger'
import { createSecurityCodeTool } from './security-code'
import { Takeover, autoReturnNote } from './takeover'
import type { Workers } from './workers'
import { ensureEnvelope } from '../agent/prefetch'
import { TALLY_MAX_ROWS } from '../agent/tally'
import { sanitizeValue } from './util'
import { MODEL_MSG } from './model-messages'
import { pickDefaultTab } from '../tools/common'
import { nobodyToAsk, UNATTENDED_HELP_MESSAGE } from './unattended'

export interface RuntimeToolHost {
  findRun(runId: string): Run | undefined
  /** "Run on the first 3 first": asks the person (inside this run's own approvals) before the rest; see AgentRuntimeImpl.sampleCheckpoint. */
  sampleCheckpoint?(run: Run, workerId: string, done: number, signal: AbortSignal): Promise<ToolResult>
  ledger: Ledger
  takeover: Takeover
  workers: Workers
  /** R101 SEC-L1: the sites that stay on this computer whose content this worker (or the lead) was handed: what it writes afterwards is derived from them. */
  contentLabels?(run: Run, workerId: string): string[]
  /** R101 SEC-L1: may a reader (the lead or a helper) be shown rows written from these sites? Without it every row is shown (tests). */
  mayShowToLead?(run: Run, sites: readonly string[]): boolean
  /** SHOP4: the model says a tab shows a robot check: the check is OFFERED to the person like one the browser found (the site is marked, the tab's bar carries Hand back, the tab is closed to the model). Returns the site, or undefined when none can be read. */
  offerCheck?(run: Run, tabId: TabId): Promise<string | undefined>
}

const ok = <T>(data: T): ToolResult<T> => ({ ok: true, delivery: 'done', data })
const err = (code: Extract<ToolResult, { ok: false }>['code'], message: string): ToolResult => ({ ok: false, delivery: 'not_sent', code, message, retryable: false })

function metaFacts(tool: string): ActionFacts {
  return { tool, kind: 'meta', effect: 'read' }
}

const progressSchema = z
  .object({
    items: z
      .array(z.object({ text: z.string().min(1).max(160), status: z.enum(['pending', 'in_progress', 'needs_review', 'done']) }).strict())
      .max(5),
  })
  .strict()

const noteSchema = z
  .object({
    text: z.string().min(1).max(400).describe('One short line: what it is, the value, and where you saw it (e.g. "Laptop A price 899 EUR, shop-a.example/laptop-a").'),
  })
  .strict()

const tallyRowSchema = z
  .object({
    page: z.coerce.string().min(1).max(80).describe('The page number or address the fact came from (e.g. 17).'),
    key: z.string().min(1).max(60).describe('What is counted, one short name used for every page (e.g. one_star, under_15, five_star_price).'),
    value: z.number().describe('The number for this page and key (e.g. 11 books, or the price 59.92).'),
    label: z.string().max(200).optional().describe('A title for a row you may rank (the book for a price). Leave it out for per-page counts.'),
  })
  .strict()

const tallySchema = z
  .object({
    rows: z.array(tallyRowSchema).max(100).optional(),
    expect: z.string().max(200).optional().describe('The pages the task must cover, e.g. "1-50" or "1,3,5-9": the tally then names the pages with no row.'),
    ask: z.enum(['sum', 'count', 'min', 'max', 'avg', 'top', 'bottom', 'pages', 'keys']).optional().describe('What to calculate over the saved rows of `key`.'),
    key: z.string().max(60).optional().describe('The key to calculate over (not needed for keys).'),
    n: z.number().int().min(1).max(20).optional().describe('How many rows for top / bottom (default 5).'),
  })
  .strict()

const trackSchema = z
  .object({
    items: z.array(z.string().min(1).max(160)).max(40).optional().describe('The parts of the task to do, one short line each (one per page, source, product, event, row). Add them all at the start.'),
    doing: z.array(z.string().min(1).max(160)).max(10).optional().describe('Parts you are working on now (an item line or its #number).'),
    done: z.array(z.object({ item: z.string().min(1).max(160).describe('The item line or its #number.'), result: z.string().min(1).max(300).describe('What you found or did: the value and where you saw it.') }).strict()).max(20).optional(),
    failed: z.array(z.object({ item: z.string().min(1).max(160), reason: z.string().min(1).max(200).describe('Why it could not be done (page down, blocked, missing).') }).strict()).max(20).optional(),
    reset: z.boolean().optional().describe('Start the list over (a different task).'),
    show: z.boolean().optional().describe('Return the whole list with every result.'),
  })
  .strict()

const helpSchema = z
  .object({
    tabId: z.string().max(100).optional().describe('The tab the user must act in (defaults to your only tab).'),
    reason: z.string().min(1).max(300).describe('What you need the user to do, in one short sentence.'),
    kind: z.enum(['login', 'captcha', '2fa', 'other']),
    ref: z.string().max(20).optional().describe('The ref (e.g. "e12") from your latest snapshot of the element or frame that blocks you: the check, or the sign-in form. Optional; it lets Acira notice when the person has cleared it.'),
  })
  .strict()

/** Per run: help requests already turned back once because the page showed no such wall. */
const prematureHelp = new WeakMap<Run, Set<string>>()
const HELP_WALL_TEXT: Record<'login' | 'captcha' | '2fa' | 'other', string> = {
  login: 'a sign-in page',
  captcha: 'a CAPTCHA or human check',
  '2fa': 'a code prompt',
  other: 'anything the person has to do',
}

const checkpointSchema = z
  .object({
    done: z.number().int().min(1).max(100_000).describe('How many items you finished so far (the first few you were told to do).'),
  })
  .strict()

const readResultSchema = z
  .object({
    helper: z.string().min(1).max(20).describe('The helper id shown with its result, e.g. "w1".'),
    what: z.enum(['answer', 'fields', 'table']).optional().describe('What to read. Leave out to see what the helper returned.'),
    table: z.string().max(80).optional().describe('For what "table": the table name.'),
    offset: z.number().int().min(0).max(1_000_000).optional().describe('Where to continue: a character for "answer", a row number for "table".'),
  })
  .strict()

const parallelSchema = z
  .object({
    tasks: z
      .array(
        z
          .object({
            goal: z.string().min(1).max(2000),
            // PAR1: what the person sees on this helper's row. The engine checks both (length, word count, host form) and shows them as plain text; neither is ever an instruction to anyone.
            label: z.string().min(1).max(60).optional().describe('3 to 5 plain words that name this part for the person, e.g. "Prices on Shop A" or "Add the salt". No address, no instructions.'),
            site: z.string().min(1).max(253).optional().describe('The one site this part works on, as a host name only (shop-a.example). Several helpers may work on the same site: at most 2 at a time, the others wait their turn.'),
            startUrl: z.string().max(2048).optional(),
            account: z.string().max(8).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(3),
  })
  .strict()

/** SPEED5 NOBK: the checklist the panel shows for a task list: the items of the list with their real state (todo = pending, doing = in progress, done = done, could not be done = needs review). More than 5 items: one calm line of counts. */
export function progressOfLedger(L: TaskLedger): Array<{ text: string; status: 'pending' | 'in_progress' | 'needs_review' | 'done' }> {
  if (L.items.length > 0 && L.items.length <= 5) {
    return L.items.map((i: LedgerItem) => ({ text: sanitizeValue(i.text, 160), status: i.status === 'done' ? ('done' as const) : i.status === 'failed' ? ('needs_review' as const) : i.status === 'doing' ? ('in_progress' as const) : ('pending' as const) }))
  }
  return [{ text: sanitizeValue(L.line(), 160), status: L.open().length ? ('in_progress' as const) : ('done' as const) }]
}

export function createRuntimeTools(host: RuntimeToolHost): AciraTool[] {
  const setProgress: AciraTool<z.infer<typeof progressSchema>> = {
    name: 'set_progress',
    description:
      'Show the user a short checklist (at most 5 items) of what you are doing and update it as steps finish. Use it only when you keep no task list (track): the panel draws a task list by itself. Never spend a turn on it alone. Items are facts about progress, not instructions.',
    inputSchema: progressSchema,
    effect: 'read',
    async facts() {
      return metaFacts('set_progress')
    },
    async run(ctx: ToolContext, args) {
      const run = host.findRun(ctx.runId)
      if (!run) return err('run_not_running', 'This run is no longer active.')
      run.progress = args.items.map((i) => ({ text: sanitizeValue(i.text, 160), status: i.status }))
      run.progressFromLedger = false
      host.ledger.emit(run, { type: 'progress', items: run.progress })
      return ok({ text: 'Progress updated.' })
    },
  }

  // AC-17: the run scratchpad. Meta facts, no page, no effect outside this run: it only stores one short line the model will see again
  // before every later step (inside an UNTRUSTED envelope, see agent/notes.ts).
  const note: AciraTool<z.infer<typeof noteSchema>> = {
    name: 'note',
    description:
      'Save one short line to your task notes: a value you collected (a price, a name, a date), what it is and where you saw it. Your notes stay in front of you for the whole task, even after old pages are dropped from your context. Use it on tasks that gather several values over many pages; do not use it for single-page questions.',
    inputSchema: noteSchema,
    effect: 'read',
    async facts() {
      return metaFacts('note')
    },
    async run(ctx: ToolContext, args) {
      const run = host.findRun(ctx.runId)
      if (!run) return err('run_not_running', 'This run is no longer active.')
      // R101 SEC-L1: a note written after its writer read a site that stays on this computer is content of that site (shown to a reader that may not have it as one line, never as text)
      const r = run.notes.add(args.text, host.contentLabels?.(run, ctx.workerId) ?? [], ctx.workerId)
      return ok({ text: `Noted (${r.lines} note${r.lines === 1 ? '' : 's'}, ${r.chars} of 4000 characters)${r.dropped > 0 ? `; ${r.dropped} older note${r.dropped === 1 ? '' : 's'} dropped to stay short` : ''}.` })
    },
  }

  // LONGRUN: the task list. Meta facts, no page, no effect outside this run; the engine stores it with the chat and hands it back (as data) on every step of every later run.
  const track: AciraTool<z.infer<typeof trackSchema>> = {
    name: 'track',
    description:
      'Keep the task list of a task with several parts: add the parts (items), mark parts you are on (doing), mark parts finished with their result (done) or impossible with the reason (failed). The list stays in front of you for the whole task, even after old pages are dropped from your context, and it is still there when the task is continued later. Use it first on any task with several pages, sources, products, events or rows; not for a single question. Call it in the same turn as your next real tool, never in a turn of its own (except to close the last items just before your answer).',
    inputSchema: trackSchema,
    effect: 'read',
    async facts() {
      return metaFacts('track')
    },
    async run(ctx: ToolContext, args) {
      const run = host.findRun(ctx.runId)
      if (!run) return err('run_not_running', 'This run is no longer active.')
      if (ctx.workerId !== 'root') return err('invalid_args', 'Only the lead keeps the task list: put your findings in your answer.')
      const sites = host.contentLabels?.(run, ctx.workerId) ?? []
      const L = run.ledger
      if (args.reset) L.reset(run.userMessages)
      if (args.items?.length) L.register(args.items)
      if (args.doing?.length) L.markDoing(args.doing)
      let unknown = 0
      for (const d of args.done ?? []) if (!L.complete(d.item, d.result, sites)) unknown++
      for (const f of args.failed ?? []) if (!L.fail(f.item, f.reason, sites)) unknown++
      // a long list is a long task: the run may use up to twice the standard budget (never when a plan or a setting named its own cap)
      if (run.budgetScalable && L.counts().total > 8) {
        run.budget.raiseFor(L.counts().total)
        run.notes.grow(L.counts().total)
      }
      // SPEED5 NOBK: while the model has no checklist of its own, the panel shows the task list itself: its items as they really stand (a list of up to 5 items; a longer one stays one calm line, as before)
      if (L.hasItems && (run.progress.length === 0 || run.progressFromLedger)) {
        run.progressFromLedger = true
        run.progress = progressOfLedger(L)
        host.ledger.emit(run, { type: 'progress', items: run.progress })
      }
      const open = L.open()
      const next = open.length ? ` Next: ${L.openList(4)}.` : ' Every item is closed: check your answer against the person\'s own words in <task_list>, then give the final answer.'
      return ok({ text: `Task list: ${L.line()}.${next}${unknown ? ` (${unknown} entr${unknown === 1 ? 'y' : 'ies'} not saved: the list is full)` : ''}${args.show ? `\n${L.full()}` : ''}` })
    },
  }

  const requestHelp: AciraTool<z.infer<typeof helpSchema>> = {
    name: 'request_user_help',
    description:
      'Ask the user to take over a tab for something only a human can do (logging in, a 2FA code, a CAPTCHA, a passkey), never for a step your tools can do, such as uploading a file the user attached (use upload). Only when that wall is really on the page now (never for a step you can do yourself, such as filling a saved card). The tab is locked while they act; you get control back when they hand back, or after a while if they do not answer. Never try to solve CAPTCHAs or guess codes yourself. For a CAPTCHA or a sign-in, give the ref of the element or frame that blocks you when your snapshot shows it: the run then carries on by itself, after a short countdown the person can stop, once that element is gone and the page is quiet.',
    inputSchema: helpSchema,
    effect: 'read',
    async facts() {
      return metaFacts('request_user_help')
    },
    async run(ctx: ToolContext, args) {
      const run = host.findRun(ctx.runId)
      if (!run) return err('run_not_running', 'This run is no longer active.')
      // Campaign UPL-1 (qwen3:8b): "Upload the attached file to the form" -> the first call was request_user_help("Upload the attached file ..."), and the run
      // waited for a person who had already given the file. Turned back ONCE per run with the call that does it; asking again goes through (the person decides).
      // Campaign final1 RS-10 (qwen3:8b): the first call was request_user_help(kind "other", "the current tab is on YouTube ... please switch to the correct
      // tab or open the products page"): the run sat in user control for 5 minutes over a step the agent does itself. kind "other" has no wall to look
      // for, so its FIRST use in a run is turned back once with what the agent's own tools do; asking again goes through (the person decides).
      // SHOP1: not for the tab of a refusal page that was withheld: the person is the only one who can open it for the agent now
      if (args.kind === 'other' && !run.siteGate.siteOfTab(args.tabId) && !run.siteGate.tabWithheld(args.tabId)) {
        const asked = prematureHelp.get(run) ?? new Set<string>()
        const upload = /\b(?:upload|attach)/i.test(args.reason)
        const key = upload ? 'upload' : 'other'
        if (!asked.has(key)) {
          asked.add(key)
          prematureHelp.set(run, asked)
          return err(
            'invalid_args',
            upload
              ? 'Attaching a file to a page is a step your tools do, not the user: open the page, take its file field\'s ref (a button such as "Choose file", "Browse" or "Upload") and call upload with that ref and files: ["<the exact path from <attached_files_on_disk>>"]. Acira asks the user before the file is sent. If no file was attached in the chat, say in your answer which file you need.'
              : 'request_user_help hands the tab to the user and waits for them. Opening, switching or navigating pages, reading, searching, clicking and filling are your own tools\' job: open the page with tabs {"action": "open", "url": "..."} or navigate, and carry on. Ask the user only for what only they can do (a sign-in, a 2FA code, a CAPTCHA, a decision only they can make); if that is truly the case, call request_user_help again.',
          )
        }
      }
      let tabId = args.tabId
      if (tabId) {
        if (!ctx.canUseTab(tabId)) return err('page_not_in_task', 'That tab is not part of this task.')
      } else {
        // R101 FIX-2: the same one rule as every browser tool (the worker's current tab; the only usable tab; otherwise a plain error asking for the id)
        const picked = pickDefaultTab(ctx, (await ctx.host.listTabs()).filter((t) => ctx.canUseTab(t.tabId)))
        if ('error' in picked) return err('invalid_args', picked.error.replace(/"tab" id/g, '"tabId"'))
        tabId = picked.tabId
      }
      // SHOP2 (real app REAL37: the model asked for help 54 s in and the task hung for minutes): a site REFUSED this task and the model asks the person only because of that. The first ask is turned back with fixed words
      // (answer now with what was read elsewhere, say what could not be read and what the person can do); an ask after that means nothing at all is left to do, and goes through as a real pause whose card says so.
      const refusedSite = run.siteGate.siteOfTab(tabId)
      if (refusedSite && run.siteGate.firstHelpAsk(refusedSite)) return err('invalid_args', MODEL_MSG.helpForRefusedSite(sanitizeValue(refusedSite, 80), run.siteGate.refusal(refusedSite)))
      // Only a real blocker: the page is looked at (read-only) for the wall the model names. When it is not there, the model is told once to carry on
      // (dogfood: "enter a code" 20 s into a checkout, then 3.5 minutes of waiting). Asking again for the same thing goes through: the person decides.
      const seen = await host.takeover.wallState(run, tabId, args.kind)
      // SHOP1: the tab of a site's refusal page that was not passed on is the very reason for the hand-over (the page has no wall the probe knows): the person is asked at once
      if (seen === 'clear' && !run.siteGate.tabWithheld(tabId)) {
        const key = `${tabId}:${args.kind}`
        const asked = prematureHelp.get(run) ?? new Set<string>()
        if (!asked.has(key)) {
          asked.add(key)
          prematureHelp.set(run, asked)
          return err('invalid_args', `That page is not showing ${HELP_WALL_TEXT[args.kind]} right now, so there is nothing for the person to do. Look at the page again (snapshot it), do the step yourself and carry on. Ask for help only when a real ${HELP_WALL_TEXT[args.kind].replace(/^an? /, '')} blocks you. If it truly does, call request_user_help again.`)
        }
      }
      // SHOP4 (RULED 15 Dec 2026, the team; the SHOP3 reviewer's leftover): the model itself says a tab shows a robot check, before the browser's own detection marked it. That is the same offer, never a pause the task waits
      // for: the first ask is turned back with the words "answer now", and an ask after that means nothing at all is left to do (the card says so and lets the person finish without the site).
      if (args.kind === 'captcha' && !refusedSite && host.offerCheck) {
        const checkSite = await host.offerCheck(run, tabId)
        if (checkSite && run.siteGate.firstHelpAsk(checkSite)) return err('invalid_args', MODEL_MSG.helpForRefusedSite(sanitizeValue(checkSite, 80), 'check'))
      }
      if (!nobodyToAsk(run)) host.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.help_requested', values: { kind: args.kind, agentSays: sanitizeValue(args.reason, 200) } })
      const handed: { note?: string; declined?: boolean; by?: 'person' | 'auto' | 'system'; unattended?: boolean } = {}
      const outcome = await host.takeover.requestHelp(run, ctx.workerId, tabId, args.kind, ctx.signal, handed, undefined, args.ref ? { ref: args.ref } : undefined)
      if (outcome === 'cancelled') return err('cancelled', 'Stopped while waiting for the user.')
      if (handed.unattended) return err('blocked_by_policy', UNATTENDED_HELP_MESSAGE) // REVIEW O5: a scheduled run has nobody to hand the tab to
      if (handed.declined) return err('denied_by_user', 'The user chose not to do this. Do not ask for it again and do not try to get past it yourself: finish what you can without it, then say plainly in your answer what is left and why.')
      if (outcome === 'timed_out') return err('timeout', 'The user did not answer in time, so control was taken back. Do not wait for them again: finish what you can without them, then tell them in plain words what is left and what you need from them.')
      // SHOP1: the person handed the tab back themselves (they opened the page and did its check): the tab of a withheld refusal page opens again for the model's reads
      if (handed.by === 'person') run.siteGate.releaseTab(tabId)
      // SECFIX2: after an AUTOMATIC continue nobody pressed Hand back: say what the browser saw, never that the person did it
      if (handed.by === 'auto') return ok({ text: `${autoReturnNote(args.kind)} Take a fresh snapshot of the tab before doing anything else.` })
      return ok({ text: `The user handed control back.${Takeover.noteSentence(handed.note)} Take a fresh snapshot of the tab before doing anything else.` })
    },
  }

  // Item 6: the person chose "run on the first 3 first". After those items the run PAUSES here and the person is asked, with what the sample cost and what the rest
  // is projected to cost. Inside the same run: the same approvals, budgets and rules apply; nothing new is authorised by answering.
  const sampleCheckpoint: AciraTool<z.infer<typeof checkpointSchema>> = {
    name: 'sample_checkpoint',
    description:
      'Call this ONLY when the person chose to run on the first items first, right after you finished those first items: it shows them the results so far and asks whether to continue with the rest. You get the answer back. Do not call it before the first items are done and written up.',
    inputSchema: checkpointSchema,
    effect: 'read',
    async facts() {
      return metaFacts('sample_checkpoint')
    },
    async run(ctx: ToolContext, args) {
      const run = host.findRun(ctx.runId)
      if (!run) return err('run_not_running', 'This run is no longer active.')
      if (!host.sampleCheckpoint) return ok({ text: 'There is no first-items step in this task. Carry on.' })
      return host.sampleCheckpoint(run, ctx.workerId, args.done, ctx.signal)
    },
  }

  // AC-10b: a helper's result that was shortened to fit is kept whole on the run; the lead reads the rest here instead of redoing the work.
  const readWorkerResult: AciraTool<z.infer<typeof readResultSchema>> = {
    name: 'read_worker_result',
    description:
      'Read more of a helper\'s result that was shortened ("Shortened to fit"). Say which helper, and what: "answer" (continue from an offset), "fields", or "table" (continue from a row). Leave what out to see what the helper returned. Use it instead of repeating the helper\'s work.',
    inputSchema: readResultSchema,
    effect: 'read',
    async facts() {
      return metaFacts('read_worker_result')
    },
    async run(ctx: ToolContext, args) {
      const run = host.findRun(ctx.runId)
      if (!run) return err('run_not_running', 'This run is no longer active.')
      if (ctx.workerId !== 'root') return err('invalid_args', 'Only the lead reads helper results.')
      // R101 SEC-L1: the rest of a helper's result is content of the sites that helper read: it passes the same gate as the first part did
      const instead = await host.workers.gateStored(run, args.helper, ctx.signal)
      if (instead !== undefined) return ok({ text: instead, withheld: true })
      return ok({ text: host.workers.readResult(run, args) })
    },
  }

  const runParallel: AciraTool<z.infer<typeof parallelSchema>> = {
    name: 'run_parallel',
    description:
      'Delegate up to 3 independent sub-tasks to helper agents that work at the same time in their own background tabs (for example the same lookup on three different sites, or independent parts on one site such as several items to find or add on one shop). Give every sub-task a short label (3 to 5 words) and its site. Use this whenever the person asks for parallel work: never open several tabs yourself and switch between them to imitate helpers, that is slower than one tab. At most 2 helpers work on one site at the same time (the others start when one ends), and changes on one site (adding to a cart, filling a form) are made one at a time. A helper cannot see this conversation: put everything it needs in its goal (what to find, where) and give its startUrl. Each helper has the same rules, approvals, Stop and budget as you (the limits are the task\'s total, never per helper) and its own step allowance inside your budget. You get each answer back as ANSWER plus DATA (JSON); combine them yourself.',
    inputSchema: parallelSchema,
    effect: 'read',
    async facts() {
      return metaFacts('run_parallel')
    },
    async run(ctx: ToolContext, args) {
      const run = host.findRun(ctx.runId)
      if (!run) return err('run_not_running', 'This run is no longer active.')
      if (ctx.workerId !== 'root') return err('invalid_args', 'Helpers cannot start more helpers.')
      const out = await host.workers.runAll(run, args.tasks, ctx.signal)
      return ok({ text: out.text })
    },
  }

  // LONGRUN4: the engine adds up what the model collected page by page. Meta facts, no page, no network, no effect outside this run: pure arithmetic over values the
  // model itself supplied, so it is never a question and never an approval. Lead and helpers write to the SAME tally (rows carry the writer), so a total never
  // depends on a helper's report being complete: a page entered twice replaces its row, a page never entered is named.
  const tally: AciraTool<z.infer<typeof tallySchema>> = {
    name: 'tally',
    description:
      'Add up what you collect over many pages WITHOUT adding in your head. Save one row per fact as you read it: rows [{page, key, value, label?}] (page = the page number or address; key = what it counts, e.g. "one_star"; value = a number; label = a title for rows you may rank, e.g. the book). Several rows go in ONE call, together with your other calls. A row with the same key, page and label replaces the earlier one, so a page entered twice is never counted twice. Your helpers write to the same tally. Set expect once ("1-50") and the tally names the pages that have no row yet. Ask (sum, count, min, max, avg, top, bottom, pages, keys) with a key to get an exact answer, and give that answer, never a sum of your own. It only calculates over what you saved: it opens no page.',
    inputSchema: tallySchema,
    effect: 'read',
    async facts() {
      return metaFacts('tally')
    },
    async run(ctx: ToolContext, args) {
      const run = host.findRun(ctx.runId)
      if (!run) return err('run_not_running', 'This run is no longer active.')
      const mayShow = (sites: readonly string[]) => host.mayShowToLead?.(run, sites) ?? true
      const parts: string[] = []
      if (args.expect) {
        const n = run.tally.setExpected(args.expect)
        parts.push(n > 0 ? `Expecting ${n} pages.` : 'Could not read the expected pages (write them as 1-50 or 1,3,5-9).')
      }
      if (args.rows?.length) {
        const r = run.tally.add(args.rows, ctx.workerId, host.contentLabels?.(run, ctx.workerId) ?? [])
        parts.push(`Saved ${r.added} new, ${r.replaced} replaced${r.refused ? `, ${r.refused} NOT saved (${run.tally.size >= TALLY_MAX_ROWS ? 'the tally is full' : 'a row needs a page, a key and a finite number'})` : ''}; ${r.rows} rows in the tally.`)
      }
      // EXEC1: a row label may be text the engine's extraction copied from a page: the answers that show labels travel in the same untrusted envelope as the digest
      if (args.ask) parts.push(['top', 'bottom', 'min', 'max'].includes(args.ask) ? ensureEnvelope(run.tally.query(args.ask, args.key, args.n, mayShow), 'agent-tally') : run.tally.query(args.ask, args.key, args.n, mayShow))
      else if (parts.length === 0) parts.push(run.tally.query('keys', undefined, 5, mayShow))
      return ok({ text: parts.join('\n') })
    },
  }

  return [setProgress, note, track, tally, requestHelp, createSecurityCodeTool(host), sampleCheckpoint, readWorkerResult, runParallel]
}
