// SPDX-License-Identifier: AGPL-3.0-only
// SKILL1: the three ways a run starts without a typed chat message (a skill from Settings, a schedule's Run now, a due schedule) against the real policy engine and a decision client.
// The SAME code runs imported (the uncut form) and bundled with the cut plugin (the release form): test/guard/skill1-starts.test.ts.
import type { RunEvent } from '../../src/contracts'
import type { DecisionClient } from '../../src/guard/decision-client'
import { createContentGuard, createPolicyEngine, createRulesPort } from '../../src/policy'
import { getLibrarySkill, renderLibrarySkill } from '../../src/skills/library'
import { FakeHost, makeHarness, makeTools, scriptedModel } from '../runtime/helpers'

export type StartKind = 'chat' | 'skill' | 'schedule'
export interface StartRow { tool: string; verdict: string | undefined; rules: string[] }

export async function runStart(kind: StartKind, env: { decisions?: DecisionClient; guardTasks?: unknown; permitDelayMs?: number; prose?: string; typed?: string[]; stopAfterMs?: number; siteFacts?: unknown; ask?: boolean; text?: string }, url: string): Promise<{ steps: StartRow[]; order: string[]; asked: number; idleMs: number; sites: string[]; cards: number; notices: string[]; state: string; errs: string[] }> {
  const guard = createContentGuard()
  const policy = createPolicyEngine({ guard })
  const rules = createRulesPort(policy)
  const errs: string[] = []
  const order: string[] = []
  const host = new FakeHost()
  const { model } = scriptedModel([{ toolCalls: [{ name: 'tabs', args: { action: 'open', url } }] }, { text: 'done' }])
  const h = makeHarness({ host, model, overrides: { policy, guard, rules, ...(env.siteFacts ? { siteFacts: (async () => env.siteFacts) as never } : {}), onError: (w: string, e: unknown) => void errs.push(`${w}: ${String((e as Error)?.message ?? e).slice(0, 200)}`), ...(env.decisions ? { decisions: new Proxy(env.decisions as object, { get: (t: any, k) => typeof t[k] === 'function' ? async (...a: unknown[]) => { const withTask = k === 'permit' && (a[0] as { task?: unknown } | undefined)?.task !== undefined; order.push(`${String(k)}${withTask ? '+task' : ''}:start`); if (k === 'permit' && env.permitDelayMs) await new Promise((r) => setTimeout(r, env.permitDelayMs)); const r = await t[k](...a); order.push(`${String(k)}${withTask ? '+task' : ''}:end`); return r } : t[k] }) as never } : {}), ...(env.guardTasks ? { guardTasks: env.guardTasks as never } : {}) } as never })
  const rendered = renderLibrarySkill(getLibrarySkill('summarize-article')!, { url })
  let runId = ''
  if (kind === 'chat') runId = (await h.rt.send({ chatId: 'c-chat', text: env.text ?? `Read ${url} and summarize it`, posture: env.ask ? 'ask_first' : 'read_only' })).runId
  else if (kind === 'skill') runId = (await h.rt.startRun({ principal: { kind: 'agent', chatId: 'c-skill' }, prompt: env.prose ?? rendered.prompt, startUrl: env.prose ? undefined : rendered.startUrl ?? url, typedWords: env.typed ?? [url], posture: 'read_only', seedRules: rendered.rules, title: 'Summarize' } as never)).runId
  else runId = (await h.rt.startRun({ principal: { kind: 'schedule', scheduleId: 's1' }, prompt: rendered.prompt, startUrl: rendered.startUrl ?? url, typedWords: [], posture: 'read_only', seedRules: rendered.rules, title: 'Daily' } as never)).runId
  if (env.stopAfterMs !== undefined) { await new Promise((r) => setTimeout(r, env.stopAfterMs)); void h.rt.stop(runId, 'user') }
  const t0 = Date.now()
  await h.rt.idle()
  const idleMs = Date.now() - t0
  const ev = h.events as RunEvent[]
  return {
    steps: ev.filter((e): e is Extract<RunEvent, { type: 'step' }> => e.type === 'step').map((e) => ({ tool: e.step.tool, verdict: e.step.verdict, rules: [...(e.step.ruleIds ?? [])] })),
    order,
    asked: h.eventsOf('approval.requested').length,
    idleMs,
    sites: ((h.runObj(runId).permit as { sites?: Array<[string, string]> } | undefined)?.sites ?? []).map((x) => x[0]),
    cards: ev.filter((e) => e.type === 'card').length,
    notices: ev.filter((e) => e.type === 'notice').map((e) => (e as { tpl?: string }).tpl ?? ''),
    state: h.rt.listRuns().find((r) => r.runId === runId)?.state ?? '?',
    errs,
  }
}
