// SPDX-License-Identifier: AGPL-3.0-only
// "Send this to Slack / Gmail / Outlook / Telegram": at the end of a run the person can share its final answer (and, if they want, the evidence page of
// the run) through an integration they already connected.
//
// How it stays an ORDINARY GATED WRITE: the send is a tool call dispatched through the runtime's own dispatcher, inside a short "hosted" run that belongs
// to the SAME chat (the person's own words are the user message: "Send this answer to sam@example.com by Gmail"). So it gets the same classification, the
// same approval card with the recipient and a preview of the text, the same digest binding, the same Stop, the same ledger entry, and its approval also
// reaches a paired phone or chat. Nothing here sends anything by itself:
//   - the panel asks (`integrations.share`, panel-only); the model cannot start a share;
//   - the run's lease covers ONE connector origin (`mcp:google`, ...), so it cannot touch a page, another connector or another account;
//   - the evidence file is attached only when the call comes from a share run that was started WITH that choice (`evidenceFor` answers for that run id
//     only), so a model that adds `attachEvidence` to an ordinary Gmail call gets "only available when sharing a finished task" and nothing is sent;
//   - chat targets (Telegram / Slack / Discord) can only ever message the paired owner themselves; the recipient is not an argument.

import { randomBytes } from 'node:crypto'
import type { AciraTool, ProfileId, Store } from '../../contracts'
import { connectorToolName } from '../client'
import type { RuntimePort } from '../ports'
import { lastAnswer } from './answer'
import type { ChannelService } from './channels/service'
import type { ChannelPlatform } from './channels/types'
import { IntegrationError, clip } from './util'
import type { WorkspaceManager } from './workspace/manager'
import { EMAIL, type Attachment } from './workspace/ops'

export type ShareTargetId = 'gmail' | 'outlook' | ChannelPlatform

export interface ShareTarget {
  id: ShareTargetId
  name: string
  kind: 'email' | 'chat'
  /** The evidence page can go along. */
  evidence: boolean
  /** One honest line (Slack cannot carry the file; chat targets reach only you). */
  note?: string
}

export interface ShareDeps {
  store: Store
  runtime: Pick<RuntimePort, 'startExternalRun' | 'chatIdOf'>
  workspace: WorkspaceManager
  channels: ChannelService
  registry?: { registerTool(tool: AciraTool, opts?: { replace?: boolean }): void; unregisterTool(name: string): void }
  activeProfileId: () => Promise<string> | string
  /** The evidence page of a FINISHED run (the audit export), or undefined when it cannot be made. */
  evidence?: (runId: string) => Promise<Attachment | undefined>
  log?: (level: 'debug' | 'info' | 'warn' | 'error', message: string, fields?: Record<string, string | number | boolean>) => void
}

interface ShareRun {
  sourceRunId: string
  evidence: boolean
}

const NAMES: Record<ShareTargetId, string> = { gmail: 'Gmail', outlook: 'Outlook', telegram: 'Telegram', slack: 'Slack', discord: 'Discord' }
const MAX_RECIPIENTS = 10

export interface ShareSendInput {
  runId: string
  target: ShareTargetId
  to?: string[]
  subject?: string
  includeEvidence?: boolean
}

export class ShareService {
  private readonly shareRuns = new Map<string, ShareRun>()

  constructor(private readonly deps: ShareDeps) {}

  /** The places this report can go right now: only integrations that are connected (and, for chats, paired). */
  targets(): ShareTarget[] {
    const out: ShareTarget[] = []
    const g = this.deps.workspace.view('google')
    if (g.connected && g.services.some((s) => s.id === 'gmail' && s.enabled)) out.push({ id: 'gmail', name: 'Gmail', kind: 'email', evidence: true })
    const m = this.deps.workspace.view('microsoft')
    if (m.connected && m.services.some((s) => s.id === 'outlook' && s.enabled)) out.push({ id: 'outlook', name: 'Outlook', kind: 'email', evidence: true, note: 'Outlook takes an attachment up to 3 MB; a bigger evidence file is not attached.' })
    for (const c of this.deps.channels.shareTargets()) {
      out.push({ id: c.platform, name: c.name, kind: 'chat', evidence: c.documents, note: c.documents ? 'Goes to you, in your paired chat.' : 'Goes to you, in your paired chat. Slack cannot carry the evidence file.' })
    }
    return out
  }

  /** Does this chat have something to share: the answer of the run, and its default subject. */
  describe(runId: string): { hasAnswer: boolean; defaultSubject: string } {
    const run = this.deps.store.repo<{ id: string; title?: string }>('runs').get(runId)
    return { hasAnswer: !!lastAnswer(this.deps.store, runId), defaultSubject: clip(run?.title ? `Report: ${run.title}` : 'Report from Acira', 200) }
  }

  /** Is this run one of ours (a share in progress)? Such a run is not a task: no nudges, no remote notifications of its own. */
  isShareRun(runId: string): boolean {
    return this.shareRuns.has(runId)
  }

  /** The evidence page for a share run that was started WITH it (and only for that run id). */
  async evidenceFor(shareRunId: string): Promise<Attachment | undefined> {
    const s = this.shareRuns.get(shareRunId)
    if (!s?.evidence) return undefined
    return this.deps.evidence?.(s.sourceRunId)
  }

  /** Starts the share and returns at once: the approval card appears in the chat; the outcome is the usual step in the chat. */
  async send(input: ShareSendInput): Promise<{ shareRunId: string; chatId: string }> {
    const answer = lastAnswer(this.deps.store, input.runId)
    if (!answer) throw new IntegrationError('no_answer', 'This task has no answer to send.')
    const available = this.targets().find((t) => t.id === input.target)
    if (!available) throw new IntegrationError('not_connected', `${NAMES[input.target]} is not connected.`)
    if ([...this.shareRuns.values()].some((s) => s.sourceRunId === input.runId)) throw new IntegrationError('busy', 'A share of this report is already waiting for your answer.')
    const chatId = this.deps.runtime.chatIdOf(input.runId) ?? this.deps.store.repo<{ id: string; chatId?: string }>('runs').get(input.runId)?.chatId
    if (!chatId) throw new IntegrationError('not_found', 'That task is no longer available.')
    const wantFile = input.includeEvidence === true && available.evidence

    let tool: string
    let origin: string
    let args: Record<string, unknown>
    let temp: AciraTool | undefined
    let words: string
    if (available.kind === 'email') {
      const to = [...new Set((input.to ?? []).map((a) => a.trim()).filter(Boolean))]
      if (to.length === 0 || to.length > MAX_RECIPIENTS) throw new IntegrationError('invalid', `Enter 1 to ${MAX_RECIPIENTS} e-mail addresses.`)
      if (!to.every((a) => EMAIL.test(a) && a.length <= 254)) throw new IntegrationError('invalid', 'One of those is not an e-mail address.')
      const subject = clip((input.subject ?? '').trim() || this.describe(input.runId).defaultSubject, 300)
      const provider = input.target === 'gmail' ? 'google' : 'microsoft'
      tool = connectorToolName(provider, input.target === 'gmail' ? 'gmail_send' : 'outlook_send_mail')
      if (!this.deps.workspace.tools().some((t) => t.name === tool)) throw new IntegrationError('not_connected', `${NAMES[input.target]} is not connected.`)
      origin = `mcp:${provider}`
      args = { to, subject, body: clip(answer, 49_000), ...(wantFile ? { attachEvidence: true } : {}) }
      words = `Send this answer to ${to.join(', ')} by ${NAMES[input.target]}${wantFile ? ', with the evidence file' : ''}`
    } else {
      const platform = input.target as ChannelPlatform
      temp = this.deps.channels.shareTool(platform, (id) => this.evidenceFor(id))
      if (!temp) throw new IntegrationError('not_paired', `${NAMES[input.target]} is not paired.`)
      tool = temp.name
      origin = `mcp:${platform}`
      args = { text: clip(answer, 49_000), ...(wantFile ? { attachEvidence: true } : {}) }
      words = `Send this answer to me on ${NAMES[input.target]}${wantFile ? ', with the evidence file' : ''}`
    }

    const profileId = (await this.deps.activeProfileId()) as ProfileId
    if (temp) this.deps.registry?.registerTool(temp, { replace: true })
    let handle: Awaited<ReturnType<RuntimePort['startExternalRun']>>
    try {
      handle = await this.deps.runtime.startExternalRun({
        pairingId: `share_${randomBytes(6).toString('hex')}`,
        client: 'Share',
        title: 'Share report',
        ...(profileId ? { profileId } : {}),
        // a lease on ONE connector origin: the run cannot touch a page, another connector or another account
        origins: [origin],
        allowActions: true,
        posture: 'ask_first',
        hosted: { text: words, chatId },
      })
    } catch (e) {
      if (temp) this.deps.registry?.unregisterTool(temp.name)
      throw new IntegrationError('share_failed', 'Could not start the share. Try again.')
    }
    this.shareRuns.set(handle.runId, { sourceRunId: input.runId, evidence: wantFile })
    void (async () => {
      let ok = false
      let end: 'done' | 'error' = 'error'
      try {
        const res = await handle.dispatch({ tool, args })
        ok = res.ok
        end = res.ok || res.code === 'denied_by_user' || res.code === 'cancelled' ? 'done' : 'error'
      } catch (e) {
        this.deps.log?.('warn', 'share dispatch failed', { target: input.target })
      } finally {
        this.shareRuns.delete(handle.runId)
        if (temp) this.deps.registry?.unregisterTool(temp.name)
        await handle.end(end).catch(() => undefined)
        this.deps.log?.('info', 'share finished', { target: input.target, ok })
      }
    })()
    return { shareRunId: handle.runId, chatId: handle.chatId }
  }
}
