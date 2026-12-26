// SPDX-License-Identifier: AGPL-3.0-only
// Evidence file: one self-contained HTML page for ONE run that a person can keep, send or archive. It holds the transcript, what Acira did step by step, every decision with the
// rule ids that made it and who decided, each approval with the screenshot that was shown (the target boxed), the screenshots of the run and the receipt. It needs no server, no
// script and no network: images are embedded, styles are inline, every text is HTML-escaped.
//
// What it never holds: a secret. The text of every step comes from the ledger's templates (never a field value), screenshots are the recorder's masked ones (password, card and
// one-time-code fields blurred; protected screenshots of sensitive sites only when the person verified for this export, marked "Protected", else left out and marked in place;
// only frames still kept under the person's retention setting exist), and the whole page's text and data block
// pass through the same scrubber as audit.export (registered secrets, key-shaped strings). Typed text, passwords and card numbers are not in the ledger in the first place.
// A SHA-256 of the data block is printed so a changed file can be told from the original.

import { createHash } from 'node:crypto'
import type { RunEvent } from '../contracts'
import { isSealedFrame } from './protected'
import type { CaptureMeta, FrameRow } from './recorder'

export interface EvidenceRun {
  id: string
  chatId: string
  state?: string
  startedAt?: number
  endedAt?: number
  title?: string
  principal?: { kind?: string; client?: string } | undefined
}

export interface EvidenceMessage {
  role?: string
  parts?: Array<{ type?: string; text?: string; filename?: string }>
}

export interface EvidenceInput {
  run: EvidenceRun
  chatTitle: string
  messages: readonly EvidenceMessage[]
  events: readonly RunEvent[]
  frames: readonly FrameRow[]
  /** The picture bytes of a stored frame (decrypted), or undefined when it is gone. Never used for a protected frame. */
  readFrame?: (runId: string, seq: number) => Uint8Array | undefined
  /** RP-2: opens a protected frame; given ONLY when the person verified it's them for this export. Without it protected frames are left out (marked in place). */
  openProtected?: (row: FrameRow) => Uint8Array | undefined
  /** When that verification happened (printed next to every included protected screenshot). */
  protectedVerifiedAt?: number
  scrub: (text: string) => string
  now: number
  appVersion?: string
}

export interface EvidenceFile {
  html: string
  fileName: string
  /** Screenshots embedded. */
  frames: number
  /** RP-2: protected screenshots embedded (after the person verified for this export) and left out. */
  protectedIncluded: number
  protectedLeftOut: number
  bytes: number
  sha256: string
}

/** At most this many screenshots, and this many bytes of them, go into the file. Approval, post-action and final frames first; then an even sample of the rest. */
export const EVIDENCE_LIMITS = { maxFrames: 80, maxFrameBytes: 6 * 1024 * 1024, maxMessages: 200, maxSteps: 2000, maxText: 4000 } as const

const esc = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

/** Single-line plain text: control, bidi and zero-width characters out. */
function plain(value: unknown, max: number): string {
  return Array.from(String(value ?? ''), (ch) => {
    const c = ch.charCodeAt(0)
    return c < 32 || c === 127 || (c >= 0x200b && c <= 0x200f) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0xfeff ? ' ' : ch
  })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

const when = (ms: number | undefined): string => (typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC') : '')
const dur = (ms: number | undefined): string => {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return ''
  const s = Math.round(ms / 1000)
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`
}
/** Redacts string values only: scrubbing the JSON text itself would mangle numbers (timestamps look like card numbers) and the embedded pictures. */
function scrubDeep(value: unknown, scrub: (t: string) => string): unknown {
  if (typeof value === 'string') return scrub(value)
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, scrub))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, scrubDeep(v, scrub)]))
  return value
}
const slug = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'run'

const DECIDER: Record<string, string> = { rule: 'a rule', user: 'you', quarantine_engine: 'the safety check', phone: 'you (phone)', stop: 'Stop' }
const VERDICT: Record<string, string> = { allow: 'allowed', ask: 'asked', block: 'blocked', quarantine: 'checked' }
const CHOICE: Record<string, string> = {
  allow_once: 'Allowed once', allow_task: 'Allowed for this task', always_site: 'Always allowed on the site', deny: 'Denied', deny_note: 'Denied with a note', edit: 'Allowed with an edit',
  never_element: 'Denied, never click this', ask_element: 'Not now, will always ask for this', expired: 'No answer in time', cancelled_by_stop: 'Canceled by Stop', stale: 'Out of date',
}

type Chosen = { row: FrameRow; bytes: Uint8Array; locked?: false } | { row: FrameRow; bytes?: undefined; locked: true }

/**
 * Chooses which frames to embed: the ones that tell the story first, then an even sample, within the count and byte caps. RP-2: a protected frame
 * is embedded only through `openProtected` (the person verified for this export); otherwise it stays in place as a locked entry with no picture.
 */
function chooseFrames(frames: readonly FrameRow[], read: (f: FrameRow) => Uint8Array | undefined, openProtected?: (f: FrameRow) => Uint8Array | undefined): Chosen[] {
  const kept = frames.filter((f) => !f.ephemeral || f.kind === 'pre').sort((a, b) => a.seq - b.seq)
  const key = kept.filter((f) => f.kind !== 'tick')
  const ticks = kept.filter((f) => f.kind === 'tick')
  const room = Math.max(0, EVIDENCE_LIMITS.maxFrames - key.length)
  const sample: FrameRow[] = []
  if (room > 0 && ticks.length) {
    const step = ticks.length / Math.min(room, ticks.length)
    for (let i = 0; i < Math.min(room, ticks.length); i++) sample.push(ticks[Math.floor(i * step)]!)
  }
  const ordered = [...key, ...sample].sort((a, b) => a.seq - b.seq).slice(0, EVIDENCE_LIMITS.maxFrames)
  const out: Chosen[] = []
  let total = 0
  for (const row of ordered) {
    if (row.protected && !openProtected) {
      out.push({ row, locked: true })
      continue
    }
    const bytes = row.protected ? openProtected!(row) : read(row)
    // never embed a still-sealed file as a "picture" (a reader that did not decrypt it)
    if (!bytes || bytes.length === 0 || isSealedFrame(bytes)) {
      if (row.protected) out.push({ row, locked: true })
      continue
    }
    if (total + bytes.length > EVIDENCE_LIMITS.maxFrameBytes) continue
    total += bytes.length
    out.push({ row, bytes })
  }
  return out
}

const protectedWords = (row: FrameRow): string => `Protected: ${row.protected?.label || 'sensitive site'}`

const jpegUri = (bytes: Uint8Array): string => `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`

function boxOverlay(box: FrameRow['box'], capture: CaptureMeta | undefined): string {
  if (!box || !capture || !(capture.imageW > 0) || !(capture.imageH > 0)) return ''
  const pct = (n: number, d: number) => `${Math.max(0, Math.min(100, (n / d) * 100)).toFixed(2)}%`
  return `<span class="box" style="left:${pct(box.x, capture.imageW)};top:${pct(box.y, capture.imageH)};width:${pct(box.width, capture.imageW)};height:${pct(box.height, capture.imageH)}"></span>`
}

const CSS = `
:root{color-scheme:light dark;--bg:#fff;--fg:#1b1b1a;--muted:#6b6a66;--line:#dcd9d2;--soft:#f6f4ef;--ok:#1f8f5f;--ask:#a8741a;--block:#c9402f}
@media (prefers-color-scheme:dark){:root{--bg:#1b1b1a;--fg:#f2f1ee;--muted:#a3a19b;--line:#3a3936;--soft:#252422}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 "Segoe UI",system-ui,-apple-system,sans-serif}
main{max-width:980px;margin:0 auto;padding:28px 20px 60px}h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:34px 0 10px;padding-top:12px;border-top:1px solid var(--line)}
.muted{color:var(--muted);font-size:13px}.meta{display:grid;grid-template-columns:max-content 1fr;gap:3px 14px;font-size:13px;margin:12px 0}.meta dt{color:var(--muted)}.meta dd{margin:0}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--muted);font-weight:600}
.v-allow{color:var(--ok)}.v-ask{color:var(--ask)}.v-block{color:var(--block)}code{font:12px ui-monospace,Consolas,monospace;background:var(--soft);padding:0 4px;border-radius:4px}
.msg{padding:8px 12px;margin:8px 0;border-radius:10px;background:var(--soft);white-space:pre-wrap;overflow-wrap:anywhere}.msg b{display:block;font-size:12px;color:var(--muted);margin-bottom:2px}
.fig{margin:14px 0;border:1px solid var(--line);border-radius:10px;overflow:hidden;background:var(--soft)}.fig .img{position:relative;display:block;line-height:0}.fig img{width:100%;height:auto;display:block}
.fig .box{position:absolute;border:3px solid #e5484d;border-radius:4px;box-shadow:0 0 0 2px rgba(255,255,255,.8)}.fig figcaption{padding:6px 10px;font-size:12px;color:var(--muted)}
.receipt{display:flex;flex-wrap:wrap;gap:10px}.receipt div{padding:8px 12px;border:1px solid var(--line);border-radius:10px;min-width:120px}.receipt b{display:block;font-size:20px}
footer{margin-top:40px;font-size:12px;color:var(--muted);border-top:1px solid var(--line);padding-top:12px;overflow-wrap:anywhere}
@media print{body{font-size:12px}.fig{break-inside:avoid}}
`

/** Builds the evidence page. Pure apart from the clock value it is given. */
export function buildEvidenceHtml(input: EvidenceInput): EvidenceFile {
  const { run, scrub } = input
  const events = input.events.slice(0, EVIDENCE_LIMITS.maxSteps * 4)
  const safe = (value: unknown, max = 300): string => esc(scrub(plain(value, max)))

  const receipt = [...events].reverse().find((e): e is Extract<RunEvent, { type: 'receipt' }> => e.type === 'receipt')?.receipt
  const approvals = new Map<string, Extract<RunEvent, { type: 'approval.requested' }>['approval']>()
  const answers = new Map<string, Extract<RunEvent, { type: 'approval.resolved' }>>()
  const quarantine = new Map<string, Extract<RunEvent, { type: 'quarantine.decided' }>['summary']>()
  for (const e of events) {
    if (e.type === 'approval.requested') approvals.set(e.approval.id, e.approval)
    else if (e.type === 'approval.resolved') answers.set(e.id, e)
    else if (e.type === 'quarantine.decided') quarantine.set(e.summary.caseId, e.summary)
  }

  const chosen = chooseFrames(input.frames, (row) => input.readFrame?.(row.runId, row.seq), input.openProtected)
  const frameBySeq = new Map(chosen.map((f) => [f.row.seq, f]))
  const frames = chosen.filter((f): f is Extract<Chosen, { locked?: false }> => !f.locked)
  const protectedIncluded = frames.filter((f) => f.row.protected).length
  const protectedLeftOut = chosen.filter((f) => f.locked).length
  const verifiedNote = input.protectedVerifiedAt ? ` . included because you verified it's you on ${esc(when(input.protectedVerifiedAt))}` : ''
  const lockedFig = (row: FrameRow): string =>
    `<figure class="fig locked"><figcaption><b>Sensitive: unlock in Acira to view</b> . ${safe(row.protected?.label || 'sensitive site', 60)} . ${esc(when(row.at))} . ${esc(row.kind)}. Not included: protected screenshots go into the file only when you verify it's you while exporting.</figcaption></figure>`
  const caption = (row: FrameRow): string => (row.protected ? ` . <b>${safe(protectedWords(row), 60)}</b>${verifiedNote}` : '')

  // ---- steps and decisions
  const stepRows: string[] = []
  for (const e of events) {
    if (e.type !== 'step') continue
    if (stepRows.length >= EVIDENCE_LIMITS.maxSteps) break
    const s = e.step
    const verdict = s.verdict ? VERDICT[s.verdict] ?? s.verdict : ''
    const rules = (s.ruleIds ?? []).map((r) => `<code>${safe(r, 80)}</code>`).join(' ')
    const worker = s.workerId && s.workerId !== 'root' ? ` <span class="muted">(${safe(s.workerId, 20)})</span>` : ''
    const outcome = s.delivery === 'unknown' ? 'outcome not confirmed' : s.delivery === 'not_sent' ? 'not done' : 'done'
    stepRows.push(
      `<tr><td>${esc(when(e.at))}</td><td>${safe(s.summary, 400)}${worker}<div class="muted">${safe(s.profile?.name ?? s.profile?.label ?? '', 40)}${s.origin ? ` . ${safe(s.origin, 120)}` : ''}</div></td>` +
        `<td class="${s.verdict ? `v-${s.verdict === 'quarantine' ? 'ask' : s.verdict}` : ''}">${esc(verdict)}</td><td>${esc(s.decidedBy ? DECIDER[s.decidedBy] ?? s.decidedBy : '')}</td><td>${rules}</td><td>${esc(outcome)}</td></tr>`,
    )
  }

  // ---- approvals with their screenshots
  const approvalBlocks: string[] = []
  for (const [id, a] of approvals) {
    const answer = answers.get(id)
    const fr = a.frameSeq !== undefined ? frameBySeq.get(a.frameSeq) : undefined
    const choice = answer ? CHOICE[answer.choice] ?? answer.choice : 'Not answered'
    const via = answer ? (answer.via === 'phone' ? 'on the phone' : answer.via === 'panel' ? 'in the panel' : answer.via === 'timeout' ? 'by timeout' : 'by Stop') : ''
    const caseSummary = a.caseId ? quarantine.get(a.caseId) : undefined
    const values = Object.entries(a.values ?? {})
      .filter(([k]) => ['tool', 'kind', 'role', 'name', 'amount', 'merchant', 'destination', 'recipient', 'site', 'fieldCount', 'fileCount'].includes(k))
      .map(([k, v]) => `${esc(k)}: ${safe(v, 120)}`)
      .join(' . ')
    approvalBlocks.push(
      `<figure class="fig"><div class="meta"><dt>What was asked</dt><dd>${safe(a.tpl, 80)} on ${safe(a.origin, 120)}</dd><dt>Details</dt><dd>${values || '-'}</dd>` +
        `<dt>Rules</dt><dd>${(a.ruleIds ?? []).map((r) => `<code>${safe(r, 80)}</code>`).join(' ') || '-'}${a.notInRequest ? ' . <b>not in your request</b>' : ''}</dd>` +
        `<dt>Safety check</dt><dd>${caseSummary ? `${safe(caseSummary.decision, 40)} (decided by ${safe(caseSummary.decidedBy, 20)}, ${esc(String(Math.round(caseSummary.latencyMs)))} ms)` : '-'}</dd>` +
        `<dt>Answer</dt><dd><b>${esc(choice)}</b> ${esc(via)}${answer ? ` . ${esc(when(answer.at))}` : ''}</dd></div>` +
        (fr && !fr.locked
          ? `<span class="img"><img alt="Screenshot shown with this question" src="${jpegUri(fr.bytes)}">${boxOverlay(fr.row.box, fr.row.capture)}</span>${fr.row.protected ? `<figcaption>${caption(fr.row).replace(/^ \. /, '')}</figcaption>` : ''}`
          : fr && fr.locked
            ? `<figcaption><b>Sensitive: unlock in Acira to view</b>. The screenshot shown with this question is protected and was not included (verify it's you while exporting to include it).</figcaption>`
            : '<figcaption>No screenshot was kept for this question.</figcaption>') +
        `</figure>`,
    )
  }

  // ---- screenshots
  const approvalSeqs = new Set([...approvals.values()].map((a) => a.frameSeq).filter((n): n is number => typeof n === 'number'))
  const gallery = chosen
    .filter((f) => !approvalSeqs.has(f.row.seq))
    .map((f) =>
      f.locked
        ? lockedFig(f.row)
        : `<figure class="fig"><span class="img"><img alt="Screenshot ${f.row.seq}" loading="lazy" src="${jpegUri(f.bytes)}">${boxOverlay(f.row.box, f.row.capture)}</span><figcaption>${esc(when(f.row.at))} . ${esc(f.row.kind)}${f.row.profile ? ` . ${safe(f.row.profile.name ?? f.row.profile.label, 40)}` : ''}${caption(f.row)}</figcaption></figure>`,
    )
    .join('')

  // ---- transcript
  const transcript = input.messages
    .slice(-EVIDENCE_LIMITS.maxMessages)
    .map((m) => {
      const text = (m.parts ?? []).filter((p) => p.type === 'text' && typeof p.text === 'string').map((p) => p.text as string).join('\n').trim()
      const files = (m.parts ?? []).filter((p) => p.type === 'file').map((p) => plain(p.filename ?? 'file', 80))
      if (!text && files.length === 0) return ''
      const body = esc(scrub(text.slice(0, EVIDENCE_LIMITS.maxText))) + (files.length ? `\n[attached: ${esc(scrub(files.join(', ')))}]` : '')
      return `<div class="msg"><b>${m.role === 'user' ? 'You' : 'Acira'}</b>${body}</div>`
    })
    .join('')

  // ---- the data block (what the hash covers)
  const data = JSON.stringify(
    { run: { id: run.id, chatId: run.chatId, state: run.state, startedAt: run.startedAt, endedAt: run.endedAt }, events: scrubDeep(events, scrub), receipt: scrubDeep(receipt, scrub) },
    null,
    1,
  )
  const dataSafe = data.replace(/</g, '\\u003c')
  const sha256 = createHash('sha256').update(dataSafe).digest('hex')

  const principal = run.principal?.kind === 'mcp' ? `an external agent (${safe(run.principal.client ?? 'unknown', 60)})` : run.principal?.kind === 'schedule' ? 'a schedule' : 'you, through Acira'
  const title = safe(input.chatTitle || run.title || 'Acira task', 120)
  const unknown = receipt && receipt.unknownOutcomes > 0
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>Acira evidence - ${title}</title><style>${CSS}</style></head><body><main>` +
    `<h1>${title}</h1><p class="muted">Evidence file made by Acira${input.appVersion ? ` ${esc(plain(input.appVersion, 20))}` : ''} on ${esc(when(input.now))}. It is a copy of what Acira recorded for this task. Passwords, card numbers and keys are never in it.</p>` +
    `<dl class="meta"><dt>Run</dt><dd><code>${esc(run.id)}</code></dd><dt>Started</dt><dd>${esc(when(run.startedAt))}</dd><dt>Ended</dt><dd>${esc(when(run.endedAt))}${run.endedAt && run.startedAt ? ` (${esc(dur(run.endedAt - run.startedAt))})` : ''}</dd>` +
    `<dt>Final state</dt><dd>${esc(run.state ?? '')}</dd><dt>Asked by</dt><dd>${principal}</dd></dl>` +
    `<h2>Receipt</h2>` +
    (receipt
      ? `<div class="receipt"><div><b>${receipt.steps}</b>steps</div><div><b>${receipt.approvals}</b>approvals</div><div><b>${receipt.asked}</b>asked you</div><div><b>${receipt.blocked}</b>blocked</div><div><b>${receipt.autoCleared}</b>cleared by rules</div><div><b>${receipt.unknownOutcomes}</b>not confirmed</div><div><b>${esc(dur(receipt.durationMs))}</b>duration</div></div>` +
        `<p class="muted">Accounts used: ${receipt.profilesUsed.map((p) => safe(p.name ?? p.label, 40)).join(', ') || '-'}. Secrets sent to the model: ${receipt.secretsToAi}. Sent without your OK: ${receipt.sentWithoutOk}.${unknown ? ' <b>At least one result was not confirmed: check the page before relying on it.</b>' : ''}</p>`
      : '<p class="muted">This run has no receipt (it did not finish normally).</p>') +
    `<h2>Transcript</h2>${transcript || '<p class="muted">No messages.</p>'}` +
    `<h2>What Acira did, and who decided</h2>${stepRows.length ? `<table><thead><tr><th>Time</th><th>Step</th><th>Decision</th><th>Decided by</th><th>Rules</th><th>Result</th></tr></thead><tbody>${stepRows.join('')}</tbody></table>` : '<p class="muted">No steps.</p>'}` +
    `<h2>Questions Acira asked you</h2>${approvalBlocks.join('') || '<p class="muted">Acira did not need to ask.</p>'}` +
    `<h2>Screenshots</h2>${gallery || '<p class="muted">No screenshots were kept for this run (recording is off, or they were deleted).</p>'}` +
    `<footer>Screenshots show the page with password, card and one-time-code fields blurred. Pages of sensitive sites (such as banking and health) are recorded as protected screenshots: ` +
    `they are included only when the person verifies it's them while exporting, and are marked "Protected". ${frames.length} screenshot${frames.length === 1 ? '' : 's'} included` +
    `${protectedIncluded ? ` (${protectedIncluded} protected)` : ''}${protectedLeftOut ? `; ${protectedLeftOut} protected screenshot${protectedLeftOut === 1 ? '' : 's'} left out` : ''}.<br>` +
    `SHA-256 of the recorded data below: <code>${sha256}</code><script type="application/json" id="acira-evidence-data">${dataSafe}</script></footer></main></body></html>`

  const clean = html // every text in it was scrubbed where it went in; the page as a whole is not scrubbed again (that would corrupt the embedded pictures)
  const stamp = new Date(input.now).toISOString().slice(0, 10)
  return { html: clean, fileName: `acira-evidence-${slug(input.chatTitle || run.title || 'task')}-${stamp}.html`, frames: frames.length, protectedIncluded, protectedLeftOut, bytes: Buffer.byteLength(clean), sha256 }
}
