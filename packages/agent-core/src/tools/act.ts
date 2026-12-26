// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-mcp/src/tools/act.ts, AGPL-3.0-or-later; modified for Acira.
//
// One tool for every page mutation. Differences from BrowserOS: refs only (no click_at/type_at/hover_at/drag_at),
// no free-form evaluate, facts() resolves what each action targets straight from CDP for the policy gate,
// run() re-resolves the target and refuses if it is no longer the element the facts described, every effectful
// CDP dispatch is gated on ctx.signal, and the result carries the post-action diff.

import { z } from 'zod'
import { closedDialogSentences } from '../cdp/dialogs'
import { CdpToolError } from '../cdp/errors'
import { detectHumanCheckOnPage } from '../cdp/human-check'
import { assertValidKeyCombo, hasLineBreak, LINE_BREAK_REFUSAL } from '../cdp/input/keyboard'
import { type NetworkWatch, STILL_LOADING_NOTE, waitForCommit, waitForInteractive } from '../cdp/interactive-wait'
import { armFileChooser } from '../cdp/file-chooser'
import { callOnElement } from '../cdp/input/geometry'
import { QUIET_AFTER_CLICK, QUIET_AFTER_INPUT, QUIET_AFTER_LIGHT, STILL_BUSY_NOTE, armQuiet, waitForLoadingDone, waitForQuiet, waitUntil } from '../cdp/settle'
import type { PageSession } from '../cdp/page-sessions'
import { describeActiveElement } from '../cdp/target-facts'
import { pageNotHttps } from '../cdp/page-security'
import { readSelectedPayee } from '../cdp/payee-read'
import { classesOf } from '../policy/classify'
import { secretFieldKind } from '../policy/secret-target'
import { collectEffectFacts } from '../cdp/effect-facts'
import { TargetEvidence, waitForRequestsIdle } from '../cdp/effect-evidence'
import type {
  ActionFacts,
  ActionKind,
  AciraTool,
  TargetFacts,
  TabInfo,
  ToolContext,
} from '../contracts'
import {
  baseFacts,
  delay,
  err,
  flaggedStop,
  makeGate,
  ok,
  requirePage,
  toToolErr,
} from './common'
import { assertTargetUnchanged, targetFor } from './facts'
import { hasFilledValues, hasTextScrubber, scrubFor } from './secrets'
import { effectOf, effectSentence, fieldNowShows, type ShowOptions } from './act-evidence'
import { BATCH_STEPS_DESCRIPTION, batchReturnSchema, batchStepsSchema } from './batch'
import { budgetsFor } from './budgets'
import { readWhenRendered } from './ready-read'
import { formatDiffText } from './format'
import { resolveTarget } from './target-match'
import { beginOverflow, likelyNavigates, type Overflow } from './act-overflow'
import { selectCustom } from './combobox'
import { ActLists } from './act-lists'
import { DownloadEvidence } from './download-evidence'

/** DL3: the element's own download target is known when it is a real address (not "#", not script, not the page itself): only then is it what binds the agent's credit; otherwise the first file the click creates. */
const ownTarget = (href: string | undefined, pageUrl: string): boolean => Boolean(href && /^(?:https?|blob|data):/i.test(href) && href.split('#')[0] !== pageUrl.split('#')[0])
import { readRowContext, rememberRow, rowKey, rowReceipt, takeRememberedRow } from '../cdp/row-context'
import { scrollUntil } from './scroll-until'
import { noteLanding } from './landing'
import { setControlOf } from '../policy/control-reading' // GUARD SRV3
import { letOwnTabLeave } from './own-tabs'

const REF = z.string().regex(/^e\d+$/, 'refs look like e12 (from the snapshot)')

const schema = z
  .object({
    tab: z.string().optional().describe('Tab id (optional when the task has one tab).'),
    kind: z.enum([
      'click',
      'type',
      'fill',
      'select',
      'press',
      'scroll',
      'hover',
      'focus',
      'check',
      'uncheck',
      'drag',
    ])
    .optional()
    .describe('What to do. Optional only when "steps" is given.'),
    ref: REF.optional().describe('Element ref from the latest snapshot, e.g. "e12".'),
    text: z
      .string()
      .max(10_000)
      .optional()
      .describe('type/fill: the text to enter. select: the option label or value.'),
    fields: z
      .array(z.object({ ref: REF, text: z.string().max(10_000) }).strict())
      .min(1)
      .max(20)
      .optional()
      .describe('fill several fields at once: [{ref, text}, ...], one entry for EVERY field the task names. Text boxes get the text; a checkbox takes "true"/"false"; a radio takes "true" (the radio of the named option, one per group); a <select> takes the option label.'),
    key: z.string().max(40).optional().describe('press: a key or combo such as "Enter", "Tab", "ArrowDown", "Shift+Tab".'),
    direction: z.enum(['up', 'down', 'left', 'right']).optional().describe('scroll direction.'),
    amount: z.number().int().min(1).max(30).optional().describe('scroll: notches (default 3).'),
    targetRef: REF.optional().describe('drag: the ref to drop onto (ref is the source).'),
    clear: z.boolean().optional().describe('type: clear the field first (fill always clears).'),
    button: z.enum(['left', 'right', 'middle']).optional().describe('click: mouse button (default left).'),
    clickCount: z.number().int().min(1).max(3).optional().describe('click: 2 for double-click.'),
    diff: z.enum(['full', 'summary', 'none']).optional().describe('Page change to return (default full).'),
    expect: z
      .object({ url: z.string().optional(), text: z.string().optional(), textGone: z.string().optional(), value: z.string().optional(), checked: z.boolean().optional(), gone: z.boolean().optional() })
      .strict()
      .optional()
      .describe('Expected result; the reply says met or not met.'),
    until: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe('scroll: keep scrolling (the page, or the element in ref) until this text is on screen; the match is brought into view.'),
    maxScrolls: z.number().int().min(1).max(100).optional().describe('scroll with until: stop after this many screens (default 25).'),
    target: z
      .object({
        role: z.string().min(1).max(40).describe('ARIA role as shown in the snapshot, e.g. link, button, textbox, checkbox, menuitem, option.'),
        name: z.string().max(300).optional().describe('Accessible name (the quoted text in the snapshot); case-insensitive, exact wins over substring.'),
        nth: z.number().int().min(1).max(50).optional().describe('1-based pick when several elements match.'),
      })
      .strict()
      .optional()
      .describe('Instead of ref: find the element by role/name on the live page now (several matches without nth are refused). Not for fields[].'),
    steps: batchStepsSchema.optional().describe(BATCH_STEPS_DESCRIPTION),
    return: batchReturnSchema.optional(),
  })
  .strict()
  .refine((a) => a.kind !== undefined || a.steps !== undefined, { message: 'act needs "kind" or "steps"' })

type Args = z.infer<typeof schema>
/** Args after validate(): a single action with its kind. */
type ActArgs = Args & { kind: NonNullable<Args['kind']> }

const READ_KINDS = new Set<NonNullable<Args['kind']>>(['scroll', 'hover'])
const RESTORE_GROUP = 'acira-restore'
/** The target's form (or code group, or the element alone): every field's value / checked / selected index, kept by reference in Acira's own object group. */
const CAPTURE_FN = `function(){
  var el = this, form = el.form || (el.closest ? el.closest('form') : null);
  var box = form || ((el.maxLength === 1 && el.parentElement && el.parentElement.parentElement) || null);
  var els = box && box.querySelectorAll ? Array.prototype.slice.call(box.querySelectorAll('input,textarea,select'), 0, 200) : [el];
  if (els.indexOf(el) < 0) els.push(el);
  var vals = els.map(function(e){ return { v: e.value, c: !!e.checked, s: typeof e.selectedIndex === 'number' ? e.selectedIndex : -1 }; });
  return { els: els, vals: vals };
}`
/** Puts the captured values back through the native setters, firing NO event (a framework's own state may lag: the page is then re-read anyway). */
const RESTORE_FN = `function(){
  var ok = true, miss = '';
  for (var i = 0; i < this.els.length; i++) {
    var e = this.els[i], v = this.vals[i];
    try {
      var proto = e instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : e instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      var d = Object.getOwnPropertyDescriptor(proto, 'value');
      var t = (e.type || '').toLowerCase();
      if (t === 'checkbox' || t === 'radio') { var dc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked'); dc.set.call(e, v.c); ok = ok && e.checked === v.c; }
      else if (t !== 'file') { if (d && d.set) d.set.call(e, v.v); else e.value = v.v; ok = ok && e.value === v.v; }
      if (v.s >= 0 && e instanceof HTMLSelectElement) { e.selectedIndex = v.s; ok = ok && e.selectedIndex === v.s; }
    } catch (err) { ok = false; miss = miss || ('error:' + i); }
    if (!ok && !miss) miss = 'field ' + i + ' ' + (e.type || e.tagName);
  }
  return ok ? true : miss;
}`
/** R101 W-EFFECTS: the kinds whose hidden effects the pre-flight probe reads (quarantine/effect-guard.ts GUARD_KINDS + HINTED_KINDS). */
const EFFECT_KINDS = new Set<NonNullable<Args['kind']>>(['type', 'fill', 'select', 'check', 'uncheck', 'press', 'drag', 'hover', 'focus'])

function need(cond: unknown, message: string): asserts cond {
  if (!cond) throw new CdpToolError('invalid_args', message)
}

/** Argument validation that does not need the page (shared by facts and run). */
function validate(args: Args): asserts args is ActArgs {
  if (args.steps !== undefined) {
    // The agent loop expands steps into ordinary single calls (batch.ts runSteps); a call that still carries them reached the
    // tool unexpanded, e.g. from a client that does not know about batching.
    throw new CdpToolError('invalid_args', 'act "steps" are expanded by the agent loop into single calls; send one action per call here.')
  }
  need(args.kind, 'act needs a "kind" (or "steps").')
  need(!(args.ref && args.target), 'act: pass "ref" or "target", not both.')
  need(args.until === undefined || args.kind === 'scroll', 'act: "until" only applies to kind "scroll".')
  const el = Boolean(args.ref || args.target)
  switch (args.kind) {
    case 'click':
    case 'hover':
    case 'focus':
    case 'check':
    case 'uncheck':
      need(el, `act ${args.kind}: "ref" (or "target") is required.`)
      break
    case 'type':
      need(el, 'act type: "ref" (or "target") is required (type into a specific field).')
      need(args.text !== undefined, 'act type: "text" is required.')
      break
    case 'fill':
      need((el && args.text !== undefined) || args.fields, 'act fill: pass "ref"/"target" and "text", or "fields".')
      need(!(el && args.fields), 'act fill: use either ref+text or fields, not both.')
      break
    case 'select':
      need(el, 'act select: "ref" (or "target") is required.')
      need(args.text, 'act select: "text" (option label or value) is required.')
      break
    case 'press':
      need(args.key, 'act press: "key" is required.')
      try {
        assertValidKeyCombo(args.key as string)
      } catch (error) {
        throw new CdpToolError('invalid_args', error instanceof Error ? error.message : String(error))
      }
      break
    case 'scroll':
      need(args.direction, 'act scroll: "direction" is required.')
      break
    case 'drag':
      need(el && args.targetRef, 'act drag: "ref" (or "target", the source) and "targetRef" are required.')
      break
  }
}

/** facts(): turn `target` into the ref of a FRESH snapshot's matching element (everything after this works on refs). */
async function withResolvedTarget(page: PageSession, args: ActArgs): Promise<ActArgs> {
  if (!args.target || args.ref) return args
  const snap = await page.retryRead(() => page.observer.snapshot())
  const entry = resolveTarget(snap.refs.byRef.values(), args.target)
  return { ...args, ref: entry.ref, target: undefined }
}

/** run(): use exactly the ref that facts() resolved and the approval covered, never a second lookup. */
function withApprovedRef(args: ActArgs, facts: ActionFacts): ActArgs {
  if (!args.target || args.ref) return args
  const ref = facts.target?.ref
  need(ref, 'act: the target was not resolved by facts().')
  return { ...args, ref, target: undefined }
}

const actToolBase: AciraTool<Args> = {
  name: 'act',
  description:
    'Interact with the page using refs from the latest snapshot. kinds: click, type (append text to a field), fill (replace a field\'s text; or several fields via fields[]), select (choose an option in a <select> or in a custom dropdown / ARIA combobox: it is opened, the option found by name, and clicked), press (a key such as Enter/Tab, optionally focusing ref first), scroll (page, or an element via ref; with "until" it keeps scrolling until some text is on screen, for long or virtualized lists), hover, focus, check, uncheck, drag (ref -> targetRef). Returns what changed on the page. If the action opens a new tab or popup it is returned as openedTabs (and is part of the task); if it opens a confirm()/prompt() dialog the result has dialogPending and handle_dialog must answer it. Refs go stale after navigation: snapshot again. Each form control line of the snapshot shows what the field accepts in parentheses (type, format, pattern, min / max / step, maxlength, accept ...): use it, and for a date or time field type exactly the stated format (format=YYYY-MM-DD). fill also sets a slider (a number) and a colour field (#RRGGBB) and reports what it now holds.',
  inputSchema: schema,
  effect: 'write',

  async facts(ctx: ToolContext, rawArgs: Args): Promise<ActionFacts> {
    validate(rawArgs)
    const { tab, page } = await requirePage(ctx, rawArgs.tab)
    const args = await withResolvedTarget(page, rawArgs)
    const facts: ActionFacts = {
      ...baseFacts('act', args.kind as ActionKind, READ_KINDS.has(args.kind) ? 'read' : 'write', tab),
    }
    if (args.kind === 'press') facts.keys = args.key
    if (args.kind === 'fill' && args.fields) {
      const fields: Array<{ target: TargetFacts; text: string }> = []
      for (const field of args.fields) {
        // Sequential: each describe uses (and releases) a shared CDP object group.
        const target = await targetFor(page, field.ref)
        const kind = fieldKindOf(target)
        if (kind === 'text') {
          refuseNonTextTarget(target, 'fill')
          refuseLineBreakInSingleLine(target, field.text)
          fields.push({ target, text: field.text })
        } else if (kind === 'checkbox') {
          // The approval and the policy see the effect ("checked" / "unchecked"), not whatever word the model used for it.
          fields.push({ target, text: wantedChecked(field.text) ? 'checked' : 'unchecked' })
        } else if (kind === 'radio') {
          if (!wantedChecked(field.text)) {
            throw new CdpToolError('invalid_args', 'A radio button cannot be unchecked; select another option of the same group instead.')
          }
          fields.push({ target, text: 'checked' })
        } else {
          fields.push({ target, text: field.text })
        }
      }
      return { ...facts, fields, effectGuard: await collectEffectFacts(page, args.fields.map((f) => f.ref), 'fill') }
    }
    if (args.ref) {
      const target = await targetFor(page, args.ref)
      // SEC fix (16 Nov): fill / type / check / uncheck would CLICK a button or link; refuse before anything is classified, asked or sent.
      if (args.kind === 'type' || args.kind === 'fill') refuseNonTextTarget(target, args.kind)
      if (args.kind === 'check' || args.kind === 'uncheck') refuseNonToggleTarget(target, args.kind)
      if (args.text !== undefined && (args.kind === 'type' || args.kind === 'fill')) {
        refuseLineBreakInSingleLine(target, args.text)
      }
      const out: ActionFacts = { ...facts, target }
      if (args.text !== undefined && (args.kind === 'type' || args.kind === 'fill' || args.kind === 'select')) {
        out.text = args.text
      }
      // A fill / type aimed at a checkbox, radio button or switch is "set it" (the same as a fields[] entry): the facts carry the effect, not the word.
      if ((args.kind === 'type' || args.kind === 'fill') && args.text !== undefined) {
        const control = fieldKindOf(target)
        if (control === 'checkbox') out.text = wantedChecked(args.text) ? 'checked' : 'unchecked'
        else if (control === 'radio') {
          if (!wantedChecked(args.text)) throw new CdpToolError('invalid_args', 'A radio button cannot be unchecked; select another option of the same group instead.')
          out.text = 'checked'
        }
      }
      if (args.kind === 'drag' && args.targetRef) {
        out.fields = [{ target: await targetFor(page, args.targetRef), text: '' }]
      }
      // R101 W-EFFECTS: what this input may do by itself (auto-submit, autosave, a live editor, a shortcut): read from the page, never from the model
      if (EFFECT_KINDS.has(args.kind)) out.effectGuard = await collectEffectFacts(page, args.kind === 'drag' && args.targetRef ? [args.ref, args.targetRef] : [args.ref], args.kind as ActionKind, args.key)
      return out
    }
    if (args.kind === 'press') {
      const { session } = await page.getSession()
      const active = await describeActiveElement(session, page.observer.currentScope?.documentId)
      return { ...facts, ...(active ? { target: active } : {}), effectGuard: await collectEffectFacts(page, [], 'press', args.key) }
    }
    return facts
  },

  // R101 W-EFFECTS: the values a guarded input may change (its form / code group), put back without events when the effect guard drops what it sent
  async captureLocal(ctx: ToolContext, rawArgs: Args, facts: ActionFacts) {
    try {
      validate(rawArgs)
      const args = withApprovedRef(rawArgs, facts)
      const { page } = await requirePage(ctx, args.tab)
      const handles: Array<{ session: import('../cdp/protocol').ProtocolApi; objectId: string }> = []
      const refs = args.fields ? args.fields.map((f) => f.ref) : args.ref ? [args.ref] : []
      const capture = async (session: import('../cdp/protocol').ProtocolApi, objectId: string): Promise<void> => {
        const h = await session.Runtime.callFunctionOn({ functionDeclaration: CAPTURE_FN, objectId, returnByValue: false, objectGroup: RESTORE_GROUP })
        if (h?.result?.objectId) handles.push({ session, objectId: h.result.objectId as string })
      }
      if (refs.length === 0) {
        const { session } = await page.getSession()
        const active = await session.Runtime.evaluate({ expression: 'document.activeElement', returnByValue: false, objectGroup: RESTORE_GROUP })
        if (active?.result?.objectId) await capture(session, active.result.objectId as string)
      }
      for (const ref of refs.slice(0, 8)) {
        const r = await page.observer.resolveRef(ref)
        const node = await r.session.DOM.resolveNode({ backendNodeId: r.backendNodeId, objectGroup: RESTORE_GROUP })
        if (node?.object?.objectId) await capture(r.session, node.object.objectId as string)
      }
      if (handles.length === 0) return undefined
      const dispose = (): void => {
        for (const s of new Set(handles.map((h) => h.session))) void s.Runtime.releaseObjectGroup({ objectGroup: RESTORE_GROUP }).catch(() => undefined)
      }
      let once: Promise<boolean> | undefined
      let lastMiss = ''
      const put = async (): Promise<boolean> => {
          let all = true
          for (const h of handles) {
            try {
              const r = await h.session.Runtime.callFunctionOn({ functionDeclaration: RESTORE_FN, objectId: h.objectId, returnByValue: true })
              if (r?.result?.value !== true) {
                all = false
                lastMiss = String(r?.result?.value ?? r?.exceptionDetails?.text ?? 'no result').slice(0, 120)
              }
            } catch (error) {
              const msg = error instanceof Error ? error.message : String(error)
              // the document the input typed into is gone (the hold's drop put the page back by loading it again): its fields are the page's own again
              if (/Cannot find context|Cannot find object|Execution context was destroyed/i.test(msg)) continue
              all = false
              lastMiss = msg.slice(0, 120)
            }
          }
          dispose()
          return all
      }
      // idempotent: a second drop path (Stop racing the answer) gets the first result, never a call on released handles
      return { dispose, restore: (): Promise<boolean> => (once ??= put()), why: () => lastMiss }
    } catch {
      return undefined
    }
  },

  async run(ctx: ToolContext, rawArgs: Args, facts: ActionFacts) {
    const { gate, writes } = makeGate(ctx.signal)
    let ov: Overflow | undefined
    let evidence: TargetEvidence | undefined
    let lists: ActLists | undefined
    let downloads: DownloadEvidence | undefined
    let endLeave: (() => void) | undefined
    try {
      validate(rawArgs)
      const args = withApprovedRef(rawArgs, facts)
      const { tab, page } = await requirePage(ctx, args.tab)
      if (ctx.signal.aborted) return err('cancelled', 'Stopped before the action.')
      endLeave = letOwnTabLeave(ctx, tab, page) // the agent's own tab, untouched by the person: a link it follows may leave a page that only holds its own typing

      // Re-resolve every target and refuse if it is no longer the element the facts described.
      await assertTargetsUnchanged(page, args, facts)
      ctx.mark?.('t.targets') // SPEED5 PHASES

      const startedBefore = page.loadStarts
      // JOB0 T2 (browser-use ax.py settle): the page's quiet observer is armed BEFORE the action is sent and the quiet window is counted from the action's start
      const actionStart = Date.now()
      await armQuiet((await page.getSession()).session)
      // Parity #4/#5/#6: dialog race (a confirm() freezes the page), popup attribution, network watch for navigations.
      ov = await beginOverflow(ctx, page, tab, args, facts)
      ctx.mark?.('t.arm')
      const scrub = hasTextScrubber(ctx.host) ? (text: string) => scrubFor(ctx.host, text) : undefined
      const fieldKinds =
        args.fields?.map((_, i) => fieldKindOf(facts.fields?.[i]?.target)) ??
        (args.ref && (args.kind === 'fill' || args.kind === 'type' || args.kind === 'click') ? [fieldKindOf(facts.target)] : undefined)
      // EXEC2 port C: what a field holds after typing is told to the model only where the engine would show it anyway: never for a password / card / one-time-code field, never
      // while the run holds vault-filled values, never a value the secret scrubber would change (tools/act-evidence.ts fieldNowShows)
      const noEcho = hasFilledValues(ctx.host)
      const showOf = (i: number): ShowOptions => {
        const t = i < 0 ? facts.target : facts.fields?.[i]?.target
        return { hidden: noEcho || !t || !!(t.isCredentialField || t.isPaymentField || t.isOtpField) || secretFieldKind(t) !== undefined, ...(scrub ? { scrub } : {}) }
      }
      // EXEC4 B: what the step does to ITS target and region is watched from before the step (value, checked, attributes, mutations, alerts, validation, focus, requests); never a way to act
      evidence = await beginEvidence(page, args, { masked: showOf(-1).hidden, ...(scrub ? { scrub } : {}) })
      // EXEC5a 1: the list a click / typing opens is found by the NEW elements that appeared (read-only watch from before the step)
      // EXEC5a 7: the row this control sits in is the same one that was judged (a virtualized or re-rendered list can put another item under the same element); refused when it is not
      const rowNote = await checkRow(tab.tabId, page, args, showOf(-1).hidden, scrub)
      lists = await ActLists.begin(page, args, facts.target)
      // EXEC5a 5: a download this step starts is reported (armed BEFORE the step; the download rules themselves are the shell's)
      if (['click', 'press', 'drag', 'select'].includes(args.kind)) downloads = await DownloadEvidence.arm(ctx, tab, page, { strict: true }) // DL3 / N4 (ruled 12 Dec 2026): while the step runs only this press's first item can be the press's, and it is UNDECLARED whatever the element's target says (the PAGE chooses a link's target): one question; only the download tool for an address declares a file
      ctx.mark?.('t.watch')
      const performed = await ov.perform(gate, (g) => perform(page, args, g, scrub, fieldKinds, showOf, lists))
      ctx.mark?.('t.perform')
      if (!performed.done) return ov.dialogPending(performed.dialog)
      const summary = performed.value
      const settled = await settle(ctx, page, args, facts, startedBefore, ov.watch, actionStart)
      noteLanding(ctx, tab.tabId, settled.url) // SPEED1: where the tab was when this step ended (extract says so when it is elsewhere later)
      const listNote = lists ? await lists.finish(scrub) : undefined
      const downloadNote = downloads ? await downloads.finishResolved() : undefined
      ctx.mark?.('t.lists')

      const liveUrl = async (): Promise<string | undefined> => settled.url ?? (await page.currentUrl().catch(() => undefined))
      // a stated expectation is waited for (bounded) instead of stopping at the first quiet window
      if (args.expect && evidence) {
        const until = Date.now() + 1_500
        while (Date.now() < until && !ctx.signal.aborted && (await evidence.check(args.expect, liveUrl)).status === 'unmet') await new Promise((r) => setTimeout(r, 100))
      }
      ctx.mark?.('t.expect')
      let diffText: string | undefined
      let diffFailure: unknown
      let diffChanged: boolean | undefined
      if ((args.diff ?? 'full') !== 'none') {
        try {
          const rawDiff = await readWhenRendered(page, () => page.observer.diff(), { signal: ctx.signal, expectContent: Boolean(settled.navigated) && !settled.loading })
          diffChanged = rawDiff.changed
          const diff = { ...rawDiff, text: scrubFor(ctx.host, rawDiff.text) }
          diffText = formatDiffText(diff, diff.afterUrl ?? tab.url, args.diff === 'summary' ? 'summary' : 'full', budgetsFor(ctx).diff).text
        } catch (diffError) {
          diffFailure = diffError
          diffText = `(could not read the page change: ${diffError instanceof Error ? diffError.message : String(diffError)}; take a snapshot)`
        }
      }
      ctx.mark?.('t.diff')
      // The tab vanished after the action was sent (closed by the page, the user or a crash): whether a click that starts a
      // submit/POST completed is unknowable, so this is NOT a success with a footnote. delivery 'unknown' makes any repeat need a
      // fresh decision instead of double-sending.
      if (writes() > 0 && (await tabIsGone(ctx, tab.tabId, diffFailure))) {
        return err(
          'internal',
          'The tab was closed while the action was running, so it may or may not have taken effect (a click can have started a submit). Check the account or page the action targeted before repeating it.',
          'unknown',
          false,
        )
      }
      // R101 P3 (H4): a click or key that led to an address on the browser's danger list: the shell cancelled it; the step ends.
      const flagged = await flaggedStop(ctx, tab.tabId)
      ctx.mark?.('t.guards')
      if (flagged) return { ...flagged, delivery: 'done' as const }
      const evidenceOut = evidence
        ? await evidence.finish({ requests: ov.watch?.requests, pageUrl: tab.url, ...(diffChanged !== undefined ? { pageDiffChanged: diffChanged } : {}), ...(args.expect ? { expect: args.expect, liveUrl } : {}) })
        : undefined
      const extras = await ov.finish()
      ctx.mark?.('t.evidence')
      const dialogs = page.drainDialogs()
      // REGFIX-B: a dialog seen here is ALREADY CLOSED (a held one returned dialogPending above): said as a plain fact, never as an open dialog, and it is not the word "dialog" (which means one is waiting)
      const dialogNote = dialogs.length ? scrubFor(ctx.host, closedDialogSentences(dialogs).join(' ')) : ''
      // EXEC2 port C: every act result says in one fixed word what happened (no change / page changed / navigated / new tab / dialog)
      const effectWord = effectOf({
        openedTab: Array.isArray((extras.data as { openedTabs?: unknown[] } | undefined)?.openedTabs) && ((extras.data as { openedTabs: unknown[] }).openedTabs.length > 0),
        navigated: Boolean(settled.navigated),
        fieldHolds: (args.kind === 'type' || args.kind === 'fill') && summary.extra.verified === true,
        diffChanged,
        ...(evidenceOut ? { evidence: evidenceOut.verdict } : {}),
      })
      // an alert is the page's own reaction: when nothing else was observed the step still did something (the old code said "dialog" here, which the engine read as one waiting)
      const effect = dialogs.some((d) => d.type === 'alert' && d.by === 'auto') && (effectWord === undefined || effectWord === 'no_change') ? 'page_changed' : effectWord
      const evidenceParts = evidenceOut ? [...evidenceOut.signals, ...(evidenceOut.notes ?? [])] : []
      const evidenceLine = evidenceParts.length ? scrubFor(ctx.host, `Evidence: ${evidenceParts.join('; ')}.`) : ''
      const expectOut = evidenceOut?.expect
      const expectLine = expectOut
        ? expectOut.status === 'met'
          ? 'Expectation: met.'
          : scrubFor(ctx.host, `Expectation: ${expectOut.status === 'unmet' ? 'not met' : 'not checked'}${expectOut.detail ? ` (${expectOut.detail})` : ''}.`)
        : args.expect
          ? 'Expectation: not checked (the page could not be read for this step).'
          : ''
      const text = [summary.text, settled.navigated ? `Page navigated to ${settled.url}.` : '', settled.loading ? STILL_LOADING_NOTE : '', settled.busy ? STILL_BUSY_NOTE : '', ...extras.notes, dialogNote, evidenceLine, listNote?.text ?? '', downloadNote?.text ?? '', rowNote, expectLine, effectSentence(effect)]
        .filter(Boolean)
        .join(' ')
      // Only a blocking human check is reported here (data, not an error); the snapshot tool reports every detection.
      const humanCheck = await detectHumanCheckOnPage(page)
      ctx.mark?.('t.humancheck')
      return ok(
        {
          text,
          ...(diffText !== undefined ? { diff: diffText } : {}),
          tab: tab.tabId,
          ...(effect ? { effect } : {}),
          ...(args.expect ? { expect: expectOut ? (expectOut.status === 'unmet' ? 'not_met' : expectOut.status) : 'not_checked' } : {}),
          // VENDOR2: the page state after the action could not be read (the result stands, the outcome is unseen): the verification debt rules open debt for it
          ...(diffFailure !== undefined ? { pageError: true } : {}),
          ...summary.extra,
          ...extras.data,
          ...(listNote?.data ?? {}),
          ...(downloadNote?.data ?? {}),
          ...(humanCheck.blocking ? { humanCheck } : {}),
        },
        // 'unknown' when a composer emptied itself after typing (it may have sent): not a success, so a repeat needs a fresh decision.
        summary.delivery ?? 'done',
      )
    } catch (error) {
      return toToolErr(error, { writes: writes() })
    } finally {
      endLeave?.()
      evidence?.dispose()
      lists?.dispose()
      downloads?.dispose()
      await ov?.dispose()
    }
  },
}

/** EXEC4 B: the steps whose own target is watched for evidence (a stated expectation watches any single step). */
const EVIDENCE_KINDS = new Set(['click', 'check', 'uncheck', 'select', 'drag', 'press'])

/** The node the step's evidence is about: its ref, or for a key press the focused element, or (only for an expectation) the document. Undefined = no per-target evidence (the page-wide diff decides). */
async function beginEvidence(page: PageSession, args: ActArgs, opts: { masked: boolean; scrub?: (text: string) => string }): Promise<TargetEvidence | undefined> {
  if (!args.expect && !EVIDENCE_KINDS.has(args.kind)) return undefined
  if (args.fields) return undefined
  try {
    if (args.ref) {
      const r = await page.observer.resolveRef(args.ref)
      return await TargetEvidence.begin(r.session, { backendNodeId: r.backendNodeId }, opts)
    }
    const { session } = await page.getSession()
    const expression = args.kind === 'press' ? 'document.activeElement || document.documentElement' : 'document.documentElement'
    const node = await session.Runtime.evaluate({ expression, returnByValue: false, objectGroup: 'acira-evidence' })
    const objectId = node?.result?.objectId as string | undefined
    return objectId ? await TargetEvidence.begin(session, { objectId }, opts) : undefined
  } catch {
    return undefined
  }
}

/** EXEC5a 7: the row check of a single-target step: the text of the enclosing row now against what it was when the step was judged. Returns the receipt words ('' when the target is in no row). */
async function checkRow(tabId: string, page: PageSession, args: ActArgs, hide: boolean, scrub?: (text: string) => string): Promise<string> {
  if (!args.ref || args.fields) return ''
  try {
    const r = await page.observer.resolveRef(args.ref)
    const row = await readRowContext(r.session, r.backendNodeId)
    if (!row) return ''
    const before = takeRememberedRow(tabId, args.ref, r.backendNodeId)
    if (before !== undefined && before !== rowKey(row.text)) {
      throw new CdpToolError('target_changed', `The row this control belongs to changed after the step was judged (a long or re-rendered list can show another item under the same element). Take a new snapshot, check which row you mean and decide again; nothing was sent.`)
    }
    return rowReceipt(row, { hide, ...(scrub ? { scrub } : {}) })
  } catch (error) {
    if (error instanceof CdpToolError) throw error
    return ''
  }
}

/** R101 P3 (H5): typing and filling steps carry the fact that the page was loaded over plain http (from the engine's state, not the address text). */
export const actTool: AciraTool<Args> = {
  ...actToolBase,
  async facts(ctx, rawArgs) {
    const facts = await actToolBase.facts(ctx, rawArgs)
    // SEC-L2a2 (item 6): the click (or Enter) that pays or transfers carries who the page says is paid (a payee picked from a list), read from the page; only for a step the classifier rates as moving money
    if (rawArgs.kind === 'click' || (rawArgs.kind === 'press' && /^(enter|return)$/i.test(String(rawArgs.key ?? '')))) {
      try {
        const cls = classesOf(facts) // GUARD U11: a cut build tests every class the step could be
        const ref = facts.target?.ref
        if ((cls.has('purchase') || cls.has('transfer')) && ref) {
          const { page } = await requirePage(ctx, rawArgs.tab)
          return { ...facts, selectedPayee: await readSelectedPayee(page, ref) }
        }
      } catch {
        /* additive: a page that cannot answer adds nothing; the step is judged as before */
      }
      return facts
    }
    if (rawArgs.kind !== 'fill' && rawArgs.kind !== 'type') return facts
    try {
      const { page } = await requirePage(ctx, rawArgs.tab)
      if ((await pageNotHttps(page)) === true) return { ...facts, pageNotHttps: true }
    } catch {
      /* the fact is additive: a page that cannot answer adds nothing */
    }
    return facts
  },
}

// EXEC5a 7: the row text of a single target is remembered when the step is judged (facts), so run can tell whether the control still sits in the same row
const actFactsPlain = actTool.facts.bind(actTool)
actTool.facts = async (ctx, rawArgs) => {
  const f = await actFactsPlain(ctx, rawArgs)
  try {
    if (rawArgs.ref && !rawArgs.fields && f.target?.backendNodeId !== undefined) {
      const { tab, page } = await requirePage(ctx, rawArgs.tab)
      const r = await page.observer.resolveRef(rawArgs.ref)
      rememberRow(tab.tabId, rawArgs.ref, r.backendNodeId, await readRowContext(r.session, r.backendNodeId))
    }
  } catch {
    /* additive: no row remembered, no row check */
  }
  return f
}

/**
 * A CR/LF in a value for a single-line <input> can only be refused at run time (it would act as Enter). Fail in facts() instead,
 * so nobody is shown an approval card for a call that can never run. textarea and non-form targets (contenteditable regions) are
 * left to the run-time check, which knows whether the element is really editable.
 */
/** What a fields[] entry is, from the approved target facts: text boxes are filled, the rest are set the way a person would. */
export type FieldKind = 'text' | 'checkbox' | 'radio' | 'select' | 'custom-select'

export function fieldKindOf(target: TargetFacts | undefined): FieldKind {
  if (!target) return 'text'
  return setControlOf(target) ?? 'text'
}

const UNCHECK_WORDS = /^(false|no|n|off|unchecked|uncheck|untick|unticked|unselected|deselect|deselected|0|disabled)$/i

/** The state a model asks for with `text` on a checkbox / radio entry: empty or a "no" word unticks, anything else ticks. */
export function wantedChecked(text: string): boolean {
  const t = text.trim()
  return t !== '' && !UNCHECK_WORDS.test(t)
}

/** Plain words for the refusal (no page text goes into an error message). */
function whatIs(target: TargetFacts): string {
  const role = (target.role ?? '').toLowerCase()
  return target.tagName === 'button' || role === 'button' ? 'a button' : target.tagName === 'a' || role === 'link' ? 'a link' : role === 'menuitem' || role === 'tab' ? `a ${role}` : 'not an editable control'
}

/** act fill / type go into text fields only: aimed at a button the executor's focusing click would press it. */
export function refuseNonTextTarget(target: TargetFacts, kind: string): void {
  if (target.isTextEntry !== false) return
  if (fieldKindOf(target) !== 'text') return // checkbox / radio / select / custom dropdown: their own rules
  // A file field (<input type=file>, shown in a snapshot as a button such as "Choose file" / "Document"): a path typed into it does nothing and
  // clicking it opens a native picker nobody can answer. Campaign UPL-1: the model was sent to "act click" here, which the gate refuses for file
  // controls, and the run ended without trying upload. Name the one call that works.
  if ((target.tagName ?? '').toLowerCase() === 'input' && (target.inputType ?? '').toLowerCase() === 'file') {
    throw new CdpToolError('invalid_args', `act ${kind}: that element is a file field, not a text field: a path typed into it is ignored and clicking it opens a file picker. To attach a file, call the upload tool with this same ref and files: ["<the exact path from <attached_files_on_disk>>"]; do not click it.`)
  }
  throw new CdpToolError('invalid_args', `act ${kind}: that element is ${whatIs(target)}, not a text field: typing into it would press it. Use act click to press a button or link.`)
}

/** act check / uncheck click the element: checkboxes, radio buttons and switches only. */
export function refuseNonToggleTarget(target: TargetFacts, kind: string): void {
  const k = fieldKindOf(target)
  if (k === 'checkbox' || k === 'radio') return
  const role = (target.role ?? '').toLowerCase()
  if (role === 'menuitemcheckbox' || role === 'menuitemradio') return
  // Only a control that is POSITIVELY a press control (button, link, submit input, menu item, tab ...) is refused. A custom checkbox / switch made of
  // plain elements (a styled <label>, a <div>, an icon) has no such marker and is toggled by clicking it, as before.
  const tag = (target.tagName ?? '').toLowerCase()
  const type = (target.inputType ?? '').toLowerCase()
  const pressControl =
    target.isTextEntry === false ||
    tag === 'button' || tag === 'a' || tag === 'summary' ||
    (tag === 'input' && (type === 'submit' || type === 'button' || type === 'image' || type === 'reset')) ||
    ['button', 'link', 'menuitem', 'tab'].includes(role)
  if (!pressControl) return
  throw new CdpToolError('invalid_args', `act ${kind}: that element is ${whatIs(target)}, not a checkbox, radio button or switch. Use act click to press it.`)
}

function refuseLineBreakInSingleLine(target: TargetFacts, text: string): void {
  if (target.tagName === 'input' && hasLineBreak(text)) {
    throw new CdpToolError('invalid_args', LINE_BREAK_REFUSAL)
  }
}

const TAB_GONE = /tab was closed|tab_closed|tab is gone/i

/** True when the tab no longer exists (the host dropped it) or the error that just came back says it was closed. */
async function tabIsGone(ctx: ToolContext, tabId: string, error?: unknown): Promise<boolean> {
  if (error !== undefined) {
    const code = (error as { code?: unknown } | null)?.code
    const message = error instanceof Error ? error.message : String(error)
    if (code === 'tab_closed' || TAB_GONE.test(message)) return true
  }
  const still = await ctx.host.getTab(tabId).catch(() => undefined)
  return still === undefined
}

async function assertTargetsUnchanged(page: PageSession, args: ActArgs, facts: ActionFacts): Promise<void> {
  const refs: Array<{ ref: string; expected?: TargetFacts }> = []
  if (args.fields) {
    for (const [i, f] of args.fields.entries()) refs.push({ ref: f.ref, expected: facts.fields?.[i]?.target })
  } else if (args.ref) {
    refs.push({ ref: args.ref, expected: facts.target })
  }
  if (args.kind === 'drag' && args.targetRef) {
    refs.push({ ref: args.targetRef, expected: facts.fields?.[0]?.target })
  }
  for (const { ref, expected } of refs) {
    // Live re-description: identity (node, document, role, name) and the attributes policy keyed on.
    await assertTargetUnchanged(page, ref, expected)
  }
}

interface Performed {
  text: string
  extra: Record<string, unknown>
  /** 'unknown' when the action may have taken effect in a way we cannot confirm (a composer that emptied itself after typing may have SENT). Default 'done'. */
  delivery?: 'unknown'
}

function describeRef(page: PageSession, ref: string): string {
  const entry = page.observer.lastRefs.get(ref)
  return entry ? `${ref} (${entry.role}${entry.name ? ` "${entry.name.slice(0, 60)}"` : ''})` : ref
}

async function perform(
  page: PageSession,
  args: ActArgs,
  gate: import('../cdp/errors').WriteGate,
  scrub?: (text: string) => string,
  fieldKinds?: FieldKind[],
  showOf?: (index: number) => ShowOptions,
  lists?: ActLists,
): Promise<Performed> {
  const input = page.input
  const o = { gate }
  switch (args.kind) {
    case 'click': {
      // BU1 (R101; browser-use tools/service.py 736-748): a click on a native <select> opens a drop-down nobody can see or answer here. It answers with the options and how to choose one; nothing is clicked.
      if (fieldKinds?.[0] === 'select' && typeof (input as { listSelectOptions?: unknown }).listSelectOptions === 'function') {
        const listed = await (input as { listSelectOptions: (ref: string) => Promise<{ options: string[]; count: number; current: string; multiple: boolean }> }).listSelectOptions(args.ref as string)
        const hide = showOf?.(-1).hidden === true // the options of a sensitive select (saved cards, accounts) are never printed
        const shown = listed.options.map((o) => JSON.stringify(o.slice(0, 80))).join(' | ')
        const more = listed.count > listed.options.length ? ` | ... (${listed.count - listed.options.length} more)` : ''
        return {
          text: `${describeRef(page, args.ref as string)} is a drop-down list: it was not clicked (a native list cannot be opened and read here). ${hide ? 'Its options are not shown. ' : `It offers ${listed.count} option${listed.count === 1 ? '' : 's'}: ${shown}${more}${listed.current ? `. It now shows ${JSON.stringify(listed.current.slice(0, 80))}` : ''}. `}Choose one with act kind "select" and the option text.`,
          extra: { select: { options: hide ? 0 : listed.options.length, count: listed.count } },
        }
      }
      // A click on an upload-looking control would open a native file dialog nobody can answer: intercept it around this click.
      const chooser = await armFileChooser(page, args.ref as string)
      // R101 RA-3: a click on a checkbox / radio / switch is read back: the page's own state before and after, so the model is told the real state (a tick that did not take is not "done")
      const readToggle = async (): Promise<boolean | undefined> => {
        try {
          return await (input as { readToggle?: (ref: string) => Promise<boolean | undefined> }).readToggle?.(args.ref as string)
        } catch {
          return undefined
        }
      }
      const toggleBefore = fieldKinds?.[0] === 'checkbox' || fieldKinds?.[0] === 'radio' ? await readToggle() : undefined // only a control the approved facts name as a checkbox / radio / switch (no extra page call before any other click)
      try {
        const outcome = await input.click(args.ref as string, {
          gate,
          button: args.button,
          clickCount: args.clickCount,
        })
        const picked = chooser ? await chooser.finish() : undefined
        await lists?.probe('click', gate) // EXEC5a 1: a combobox that opened nothing gets one ArrowDown (Skyvern handler.py 11465-11481)
        const toggleAfter = toggleBefore === undefined ? undefined : await readToggle()
        const toggleNote = toggleAfter === undefined || toggleBefore === undefined ? '' : toggleAfter !== toggleBefore ? ` It is now ${toggleAfter ? 'ticked' : 'unticked'} (read back from the page).` : ` The click did not change it: the page still shows it as ${toggleAfter ? 'ticked' : 'unticked'}.`
        // click-probe.ts: the page did not see the first mouse event (a hidden window can swallow it), so it was sent once more.
        const retryNote = outcome.retried
          ? outcome.landed === false
            ? ' The page did not receive the mouse click even after a second try: it may not have happened, check the page before relying on it.'
            : ' (The first mouse event did not reach the page, so the click was sent once more; it was received.)'
          : ''
        return {
          text: `Clicked ${describeRef(page, args.ref as string)}.${retryNote}${toggleNote}${picked?.opened ? ' That opened a file picker, which Acira intercepted (no dialog is shown): attach the file with upload, using this same ref.' : ''}`,
          extra: {
            via: outcome.method,
            ...(toggleAfter !== undefined && toggleBefore !== undefined ? { toggle: { on: toggleAfter, changed: toggleAfter !== toggleBefore } } : {}),
            ...(outcome.retried ? { clickRetried: true } : {}),
            ...(outcome.retried && outcome.landed === false ? { clickReceived: false } : {}),
            ...(picked?.opened ? { fileChooser: picked.mode === 'selectMultiple' ? 'multiple' : 'single' } : {}),
          },
        }
      } finally {
        await chooser?.dispose()
      }
    }
    case 'hover':
      await input.hover(args.ref as string, o)
      return { text: `Hovered ${describeRef(page, args.ref as string)}.`, extra: {} }
    case 'focus':
      await input.focus(args.ref as string, o)
      return { text: `Focused ${describeRef(page, args.ref as string)}.`, extra: {} }
    case 'check':
      await input.check(args.ref as string, o)
      return { text: `Checked ${describeRef(page, args.ref as string)} (read back: ticked).`, extra: { toggle: { on: true, changed: true } } }
    case 'uncheck':
      await input.uncheck(args.ref as string, o)
      return { text: `Unchecked ${describeRef(page, args.ref as string)} (read back: unticked).`, extra: { toggle: { on: false, changed: true } } }
    case 'select': {
      // Custom dropdowns / ARIA comboboxes (parity #6); undefined means a native <select>, handled below.
      const hide = showOf?.(-1).hidden === true // a payment / credential / one-time-code field, or a run that holds vault-filled values: no option text is shown
      const custom = await selectCustom(page, args.ref as string, args.text as string, gate, (r) => describeRef(page, r))
      if (custom) return hide ? { ...custom, text: `Selected the requested option in ${describeRef(page, args.ref as string)} (the option text is not shown for this field).` } : custom
      const selected = await input.selectOption(args.ref as string, args.text as string, { ...o, hideValues: hide })
      return { text: hide ? `Selected the requested option in ${describeRef(page, args.ref as string)} (the option text is not shown for this field).` : `Selected "${selected.label}" in ${describeRef(page, args.ref as string)}.`, extra: {} }
    }
    case 'type': {
      // aimed at a checkbox / radio / switch / select: set it the way a person would (see setNonTextField), never a click-to-focus
      if (fieldKinds?.[0] && fieldKinds[0] !== 'text') return { text: await setNonTextField(page, input, { ref: args.ref as string, text: args.text as string }, fieldKinds[0], gate), extra: {} }
      const out = await input.type(args.ref as string, args.text as string, { gate, clear: args.clear })
      return typedSummary(page, args.ref as string, 'Typed into', out, showOf?.(-1))
    }
    case 'fill': {
      if (args.fields) {
        const lines: string[] = []
        let allVerified = true
        let cleared = false
        for (const [i, f] of args.fields.entries()) {
          const kind = fieldKinds?.[i] ?? 'text'
          if (kind !== 'text') {
            lines.push(await setNonTextField(page, input, f, kind, gate))
            continue
          }
          const out = await input.fill(f.ref, f.text, o)
          allVerified &&= out.verified
          const summary = typedSummary(page, f.ref, 'Filled', out, showOf?.(i))
          lines.push(summary.text)
          if (summary.delivery === 'unknown') {
            // A composer emptied itself: it may have sent. Do not type into the remaining fields on top of an unknown state.
            cleared = true
            break
          }
        }
        const unset = cleared ? '' : await unsetChoicesNote(page, args.fields[0]?.ref)
        return { text: lines.join(' ') + unset, extra: { verified: allVerified, ...(cleared ? { composer_cleared: true } : {}) }, ...(cleared ? { delivery: 'unknown' as const } : {}) }
      }
      if (fieldKinds?.[0] && fieldKinds[0] !== 'text') return { text: await setNonTextField(page, input, { ref: args.ref as string, text: args.text as string }, fieldKinds[0], gate), extra: {} }
      const out = await input.fill(args.ref as string, args.text as string, o)
      const filled = typedSummary(page, args.ref as string, 'Filled', out, showOf?.(-1))
      return filled.delivery === 'unknown' ? filled : { ...filled, text: filled.text + (await unsetChoicesNote(page, args.ref as string)) }
    }
    case 'press': {
      // F9b (agent review, 17 Dec 2026): Enter / Space on a focused button opens a file picker exactly like a click: intercepted the same way, never a native dialog over the person's window
      const chooser = await armFileChooser(page, args.ref ?? '')
      try {
        await input.press(args.key as string, args.ref, o)
        const picked = chooser ? await chooser.finish() : undefined
        const pickerNote = picked?.opened ? ` That opened a file picker, which Acira intercepted (no dialog is shown): attach the file with upload, using ${args.ref ? 'this same ref' : 'the ref of the control that opened it'}.` : ''
        return { text: `Pressed ${args.key}${args.ref ? ` on ${describeRef(page, args.ref)}` : ''}.${pickerNote}`, extra: picked?.opened ? { fileChooser: picked.mode === 'selectMultiple' ? 'multiple' : 'single' } : {} }
      } finally {
        await chooser?.dispose()
      }
    }
    case 'scroll': {
      if (args.until) {
        return scrollUntil(
          page,
          { direction: args.direction as 'up' | 'down' | 'left' | 'right', amount: args.amount, ref: args.ref, until: args.until, maxScrolls: args.maxScrolls },
          gate,
          (r) => describeRef(page, r),
          { scrub },
        )
      }
      const out = await input.scroll(args.direction as 'up' | 'down' | 'left' | 'right', args.amount ?? 3, args.ref, o)
      // EXEC4 C4 (nanobrowser core/tools/act.ts scroll receipt): where the page is now, how tall it is, and whether the end was reached (the model stops scrolling at the bottom)
      let where = ''
      let scrolledLate = false
      let atEnd: boolean | undefined
      let extraPos: Record<string, number> = {}
      if (!args.ref) {
        try {
          const { session } = await page.getSession()
          // EXEC5a (nanobrowser core/tools/act.ts settleScroll, Apache-2.0, lines 176-195): a page with smooth scrolling is still moving right after the wheel event; the offset is polled until it stops
          // changing (50 ms steps, 1 s at most), so "nothing moved" is never said while the page is still animating
          const read = async (): Promise<{ y: number; h: number; vh: number } | undefined> =>
            ((await session.Runtime.evaluate({ expression: '(function(){var e=document.scrollingElement||document.documentElement;return {y:Math.round(e.scrollTop),h:Math.round(e.scrollHeight),vh:Math.round(window.innerHeight)}})()', returnByValue: true })) as { result?: { value?: { y: number; h: number; vh: number } } }).result?.value
          let v = await read()
          const settleStart = Date.now()
          let still = 0
          while (v && Date.now() - settleStart < 1_000) {
            gate('check') // Stop ends the settle loop at once
            await new Promise((resolve) => setTimeout(resolve, 50))
            const next = await read()
            if (!next) break
            still = next.y === v.y ? still + 1 : 0
            v = next
            if (still >= 2 && (v.y !== Math.round(out.after?.y ?? v.y) || Date.now() - settleStart > 300)) break
          }
          if (v && out.after && Math.abs(v.y - out.after.y) > 1) scrolledLate = true
          if (v && Number.isFinite(v.h)) {
            atEnd = v.y + v.vh >= v.h - 2
            where = ` (now at ${v.y} of ${Math.max(0, v.h - v.vh)} px, page ${v.h} px tall${atEnd && args.direction === 'down' ? '; end reached' : v.y <= 0 && args.direction === 'up' ? '; top reached' : ''})`
            extraPos = { pageHeight: v.h, viewportHeight: v.vh }
          }
        } catch {
          // a page that cannot answer: the receipt keeps the old words
        }
      }
      return {
        text: `Scrolled ${args.direction}${args.ref ? ` inside ${describeRef(page, args.ref)}` : ''}${
          out.scrolled || scrolledLate ? '' : ' (nothing moved: already at the edge?)'
        }${where}.`,
        extra: { ...(out.after ? { scrollY: Math.round(out.after.y), scrollX: Math.round(out.after.x) } : {}), ...extraPos, ...(atEnd !== undefined ? { atEnd } : {}) },
      }
    }
    case 'drag': {
      await input.drag(args.ref as string, args.targetRef as string, o)
      return {
        text: `Dragged ${describeRef(page, args.ref as string)} onto ${describeRef(page, args.targetRef as string)}.`,
        extra: {},
      }
    }
  }
}

/** A fields[] entry that is not a text box: tick / untick, pick the radio, choose the option (native <select> or custom dropdown). */
async function setNonTextField(
  page: PageSession,
  input: PageSession['input'],
  f: { ref: string; text: string },
  kind: Exclude<FieldKind, 'text'>,
  gate: import('../cdp/errors').WriteGate,
): Promise<string> {
  const o = { gate }
  const what = describeRef(page, f.ref)
  switch (kind) {
    case 'checkbox':
      if (wantedChecked(f.text)) {
        await input.check(f.ref, o)
        return `Checked ${what}.`
      }
      await input.uncheck(f.ref, o)
      return `Unchecked ${what}.`
    case 'radio':
      await input.check(f.ref, o)
      return `Selected ${what}.`
    default: {
      if (kind === 'custom-select') {
        const custom = await selectCustom(page, f.ref, f.text, gate, (r) => describeRef(page, r))
        if (custom) return custom.text
      }
      const selected = await input.selectOption(f.ref, f.text, o)
      return `Selected "${selected.label}" in ${what}.`
    }
  }
}

/** Never echoes the field's value: it may be a password/card number. Reports only whether it landed. */
// Radio groups in the filled field's form (or fieldset / radiogroup) that still have no choice, read-only. Only visible, enabled groups count; the labels
// are page text (the tool result is wrapped as untrusted like the rest of it). At most 4 groups of 8 options.
const UNSET_CHOICES_FN = `function(){
  var el=this,root=null;
  try{root=el.form||(el.closest?el.closest('form,fieldset,[role=radiogroup],[role=form]'):null)}catch(e){}
  if(!root)return [];
  function txt(s){return String(s||'').replace(/\\s+/g,' ').trim()}
  function vis(n){try{if(!n)return false;var s=getComputedStyle(n);if(s.display==='none'||s.visibility==='hidden')return false;var r=n.getBoundingClientRect();return r.width>0&&r.height>0}catch(e){return false}}
  function lab(r){var l='';try{if(r.labels&&r.labels.length)l=txt(r.labels[0].innerText||r.labels[0].textContent)}catch(e){}return l||txt(r.getAttribute('aria-label'))||txt(r.value)}
  var groups={},order=[],radios=root.querySelectorAll('input[type=radio]');
  for(var i=0;i<radios.length;i++){
    var r=radios[i];if(r.disabled)continue;
    var n=r.name||('#'+i);
    if(!groups[n]){var fs=r.closest('fieldset'),lg=fs?fs.querySelector('legend'):null,rg=r.closest('[role=radiogroup]');groups[n]={chosen:false,shown:false,opts:[],label:txt(lg?lg.textContent:'')||(rg?txt(rg.getAttribute('aria-label')):'')||txt(r.name)};order.push(n)}
    var g=groups[n];if(r.checked)g.chosen=true;
    if(vis(r)||(r.labels&&r.labels.length&&vis(r.labels[0])))g.shown=true;
    if(g.opts.length<8){var t=lab(r);if(t)g.opts.push(t.slice(0,40))}
  }
  var out=[];
  for(var j=0;j<order.length&&out.length<4;j++){var q=groups[order[j]];if(!q.chosen&&q.shown&&q.opts.length)out.push({label:q.label.slice(0,60),options:q.opts})}
  return out;
}`

/**
 * Campaign RS-8 (httpbin pizza form, qwen3:8b): "name Riley Test, medium size, Bacon" -> one fields[] call with the name and Bacon, then a final answer; the
 * size radio was never set, and nothing in the result showed it. After a fill, the result now names the radio groups of that form that still have no
 * choice, so any model can compare them with the task. Best effort: no form, no page access or a slow page add nothing.
 */
export async function unsetChoicesNote(page: PageSession, ref: string | undefined): Promise<string> {
  if (!ref) return ''
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const read = (async () => {
      const el = await page.observer.resolveRef(ref)
      return (await callOnElement(el.session, el.backendNodeId, UNSET_CHOICES_FN)) as Array<{ label: string; options: string[] }> | undefined
    })().catch(() => undefined)
    const groups = await Promise.race([read, new Promise<undefined>((r) => (timer = setTimeout(() => r(undefined), 1500)))])
    if (!Array.isArray(groups) || groups.length === 0) return ''
    const list = groups.map((g) => `${g.label ? `"${g.label}" ` : ''}(${g.options.map((o) => `"${o}"`).join(' / ')})`).join('; ')
    return ` Still no choice in this form's ${groups.length === 1 ? 'radio group' : 'radio groups'}: ${list}. If the task names one of these choices, select it now: act fill with fields: [{"ref": <that radio's ref>, "text": "true"}] (refs from the snapshot); otherwise leave it.`
  } catch {
    return ''
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export function typedSummary(
  page: PageSession,
  ref: string,
  verb: string,
  out: { verified: boolean; expectedLength: number; actualLength: number; actual?: string; note?: string; editor?: string; method?: string; cleared?: boolean; overlay?: boolean; held?: string; asked?: string },
  show?: ShowOptions,
): Performed {
  const base = `${verb} ${describeRef(page, ref)}${out.overlay ? ' (into the input its dropdown opened)' : ''}`
  // BU2: a slider / colour field says exactly what the control holds after the step (read back), never a character count
  if (out.held !== undefined) {
    const via = out.method === 'arrows' ? 'with the arrow keys' : 'by setting its value (input and change events sent)'
    if (out.verified) return { text: `${base} to "${out.held}" ${via}; read back: it holds "${out.held}".`, extra: { verified: true, held: out.held } }
    return {
      text: `${base} ${via}, but it now holds "${out.held}", not the "${out.asked ?? ''}" asked for: the page may have kept it inside its min / max, snapped it to its step, or rewritten it. Check with a snapshot before continuing.`,
      extra: { verified: false, held: out.held },
    }
  }
  // Rich-text editors (cdp/input/editors.ts) also say which family took the text and how it went in (insertText / insertText+shift-enter / keys).
  const how = out.editor ? { editor: out.editor, ...(out.method ? { method: out.method } : {}) } : {}
  // The box emptied itself after the text went in: it may have been SENT. Not a success, not an error: delivery 'unknown', so a repeat needs a fresh decision.
  if (out.cleared) {
    return {
      text: `${base}. ${out.note ?? 'The message box emptied after typing — it may have been sent. Check before retrying.'}`,
      extra: { verified: false, composer_cleared: true, ...how },
      delivery: 'unknown',
    }
  }
  if (out.verified) {
    return { text: `${base} (${out.actualLength} characters, verified).`, extra: { verified: true, ...how } }
  }
  // Rich-text editors explain themselves: Google Docs cannot be read back, a composer may have sent or cleared the text.
  if (out.note) return { text: `${base}. ${out.note}`, extra: { verified: false, ...how } }
  // EXEC2 port C: the read-back says what the field now shows (unless it is a secret / masked field: then lengths only, as before)
  const shows = typeof out.actual === 'string' && show ? fieldNowShows(out.actual, show) : ''
  // F5 (agent review, 17 Dec 2026): the same count but other text ("holds 3 characters instead of the 3 expected" said nothing)
  const held = out.actualLength === out.expectedLength ? 'does not hold exactly the text that was typed (the same number of characters, but different text)' : `holds ${out.actualLength} characters instead of the ${out.expectedLength} expected`
  return {
    text: `${base}, but the field ${held}: the page may have reformatted, truncated or rejected the input.${shows} Check with a snapshot before continuing.`,
    extra: { verified: false },
  }
}

/**
 * Let the page react to an action, then follow any navigation it started. Adaptive (DOM-quiet) instead of a fixed
 * sleep: ~100 ms typical. `startedBefore` is page.loadStarts captured before the action; a change means a load began.
 */
/** The longest the step waits for the in-page requests it started (nanobrowser evidence.ts CAP_MS). */
const REQUEST_IDLE_CAP_MS = 1_500
/** The longest the settle waits for a loading indicator to go (after the DOM-quiet and request waits). */
const LOADING_CAP_MS = 1_500

async function settle(
  ctx: ToolContext,
  page: PageSession,
  args: ActArgs,
  facts: ActionFacts,
  startedBefore: number,
  watch?: NetworkWatch,
  since?: number,
): Promise<{ navigated: boolean; url?: string; loading?: boolean; busy?: boolean }> {
  const before = page.observer.currentScope
  try {
    const { session } = await page.getSession()
    // SPEED5 LIGHT: a field entry inside a batch, not its last action (the dispatcher says so from the batch): a short quiet window and a short loading wait; a combobox keeps the full wait (its list is read next);
    // the value check is done by the entry itself, and a navigation the entry starts is still waited for below
    const lightEntry = ctx.lightSettle === true && (args.kind === 'fill' || args.kind === 'type') && facts.target?.role !== 'combobox'
    const quiet =
      args.kind === 'hover' || args.kind === 'focus' || args.kind === 'scroll' || lightEntry
        ? QUIET_AFTER_LIGHT
        : args.kind === 'click' || args.kind === 'check' || args.kind === 'uncheck' || args.kind === 'drag'
          ? QUIET_AFTER_CLICK
          : QUIET_AFTER_INPUT
    const stillInPage = await waitForQuiet(session, quiet, ctx.signal, since)
    ctx.mark?.('t.quiet')
    // A click on a link/submit (or Enter in a form) usually starts a navigation a moment later: give it a chance to begin.
    const mayNavigate = likelyNavigates(args.kind, args.key, facts.target)
    if (mayNavigate && page.loadStarts === startedBefore) {
      await waitUntil(() => page.loadStarts !== startedBefore, 600, ctx.signal)
    }
    ctx.mark?.('t.nav_wait')
    const mainFrameId = await session.Page.getFrameTree()
      .then((t: any) => t?.frameTree?.frame?.id as string | undefined)
      .catch(() => undefined)
    const mainLoading = mainFrameId ? page.isFrameLoading(mainFrameId) : false
    let loading = false
    if (!stillInPage || page.loadStarts !== startedBefore || mainLoading) {
      // Parity #6: "usable" = past DOMContentLoaded + quiet DOM + no script/XHR in flight (cap 8 s), not the full load event
      // that one slow image can hold for tens of seconds. First wait for the new document to commit (the old one still
      // reports "complete" until then).
      if (mainFrameId) {
        await waitForCommit(page, { beforeDocumentId: before?.documentId, isLoading: () => page.isFrameLoading(mainFrameId), signal: ctx.signal })
      }
      ctx.mark?.('t.commit')
      loading = !(await waitForInteractive(page, { signal: ctx.signal, watch })).settled
      ctx.mark?.('t.interactive')
    }
    // EXEC4 B (nanobrowser evidence.ts settle, browser-use ax.py settle): a click or key that started in-page requests (add to cart, suggestions, a route fetch) is read AFTER they finish (bounded 1.5 s),
    // then the page gets one short quiet window to render the answer; before this the result was read 100 ms after the click and said "no change"
    if (!loading && watch && watch.pendingInPage() > 0) {
      const idle = await waitForRequestsIdle(watch, REQUEST_IDLE_CAP_MS, ctx.signal)
      if (idle.waitedMs > 0) await waitForQuiet(session, QUIET_AFTER_INPUT, ctx.signal)
      ctx.mark?.('t.requests')
    }
    // EXEC5a 3 (Skyvern page.py 554-707 loading probe, domUtils.js 4143 animations finished): ONE bounded wait for spinners / skeletons / aria-busy regions and running animations, part of this settle
    let busy = false
    if (!loading) busy = (await waitForLoadingDone(session, quiet === QUIET_AFTER_LIGHT ? 400 : LOADING_CAP_MS, ctx.signal)).busy
    ctx.mark?.('t.loading')
    const tree = await session.Page.getFrameTree().catch(() => undefined)
    const frame = tree?.frameTree?.frame
    const docId = frame?.loaderId ? `${frame.id}:${frame.loaderId}` : undefined
    const navigated = Boolean(before && docId && before.documentId !== docId)
    return { navigated, url: frame?.url, loading, ...(busy ? { busy } : {}) }
  } catch {
    return { navigated: false }
  }
}

export type { TabInfo }
