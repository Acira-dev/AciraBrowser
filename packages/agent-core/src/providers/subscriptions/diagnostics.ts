// SPDX-License-Identifier: AGPL-3.0-only
// R101 INT-REAL: "Sign-in details". Every sign-in (and every later refresh or refused request) leaves a short, local record of WHAT HAPPENED, step by step: when, which host,
// the HTTP status, the provider's own error code and sentence. It exists so that one real attempt on a real account tells exactly where a flow fails (the code exchange of
// ChatGPT answered `invalid_grant` on the real service and no mock could say why).
//
// What it never holds: a token, an authorization code, a PKCE verifier, a state or nonce, a request or response body, a query string, an e-mail address. Facts only:
// host, path without its query, status, the provider's error code, a scrubbed and clipped sentence, and yes/no or length facts ("code: present", "verifier: 43 chars").
// Records live in the app's own database next to the subscription rows (id `diag:<flow>`), the last few attempts per flow; the panel shows them as text with Copy.

import type { Store } from '../../contracts'
import type { SubscriptionId } from './defs'
import type { FetchLike } from './oauth-util'

export type DiagKind = 'sign-in' | 'refresh' | 'use'
export type DiagOutcome = 'connected' | 'failed' | 'cancelled' | 'running'

export interface DiagStep {
  /** Epoch ms. */
  at: number
  /** A short word or phrase: "authorize page opened", "POST /api/accounts/oauth/token". */
  step: string
  host?: string
  status?: number
  /** The provider's own error code ("invalid_grant"). */
  code?: string
  /** Facts in words: "client_id: oaiapp_... (from the callback)"; scrubbed and clipped. */
  note?: string
  /** The same step happened this many times in a row (the last one at `lastAt`). */
  repeat?: number
  lastAt?: number
}

export interface DiagAttempt {
  /** Unique per attempt (two can start in the same millisecond). */
  id: string
  flow: SubscriptionId
  kind: DiagKind
  startedAt: number
  endedAt?: number
  outcome: DiagOutcome
  /** The person-readable sentence the flow ended with (the same words Settings shows). */
  result?: string
  steps: DiagStep[]
}

interface DiagRow {
  id: string
  attempts: DiagAttempt[]
  updatedAt: number
}

/** Attempts kept per flow, steps kept per attempt, and the longest note: a record is small by construction. */
const MAX_ATTEMPTS = 4
const MAX_STEPS = 60
const MAX_NOTE = 360

// ---- scrubbing -------------------------------------------------------------------------------------------------------------------

/**
 * Anything that could be a credential is replaced before it is stored: a JWT, a `Bearer` value, a vendor key shape, `code=`/`state=`/`token=`-style assignments and every
 * long opaque run of URL-safe characters (an authorization code, a verifier, a refresh token are all 20+ such characters). Short words (error codes, client ids that are
 * 'oaiapp_' + 25 characters are cut by the same rule, so a client id is written with `clientIdShape`) survive.
 */
export function scrubDiag(text: string): string {
  return shapes(text)
    // an assignment of a credential-named field to a VALUE (12+ URL-safe characters); the facts "code: present (43 chars)" / "access_token: yes" are words and stay
    .replace(/\b(code|state|nonce|token|access_token|refresh_token|id_token|client_secret|code_verifier|verifier|password|secret|api[_-]?key)\s*[=:]\s*[A-Za-z0-9._~+/=-]{12,}/gi, '$1=[removed]')
    .replace(/[A-Za-z0-9_-]{24,}/g, (run) => (run.length >= 48 || /\d/.test(run) || /[A-Z]/.test(run) ? '[removed]' : run))
    .replace(/[A-Za-z0-9+/]{32,}={0,2}/g, '[removed]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The step's own words (a method and a path made of known words): only the unmistakable credential shapes are removed, so `/api/accounts/oauth/token` survives. */
function shapes(text: string): string {
  return text
    .replace(/\p{Cc}/gu, ' ')
    .replace(/eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, '[jwt]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [removed]')
    .replace(/\b(?:sk|rk|pk|gsk|xai|AIza|ghp|gho|ghu|ghs|github_pat|ya29)[-_A-Za-z0-9.]{12,}/g, '[key]')
}

const clip = (text: string, n = MAX_NOTE): string => (text.length > n ? `${text.slice(0, n - 3)}...` : text)
const stepWords = (step: string): string => clip(shapes(step).replace(/\s+/g, ' ').trim(), 80)

/** `oaiapp_bN4P...` -> "oaiapp_ + 25 chars": the kind of client id, never the value itself. */
export function clientIdShape(id: string | null | undefined): string {
  if (!id) return 'absent'
  const m = /^([a-z]+_)[A-Za-z0-9]+$/.exec(id)
  return m ? `${m[1]}... (${id.length - m[1].length} chars)` : `${id.length} chars`
}

/** The facts of an address that are safe to keep: its host and its path, never its query or fragment, and never a path that carries a one-time value. */
export function safeUrl(input: string): { host: string; path: string } {
  try {
    const u = new URL(input)
    const loopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]'
    const path = u.pathname.split('/').map((seg) => (/^[\w.-]{26,}$/.test(seg) || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(seg) ? ':id' : seg)).join('/')
    return { host: loopback ? `${u.hostname}:${u.port || '80'}` : u.host, path }
  } catch {
    return { host: 'unknown', path: '' }
  }
}

/** The provider's own error facts from a JSON body of any of the shapes seen: `{error:"invalid_grant"}`, `{error:{code,type,message}}`, `{detail}`. */
export function errorFacts(json: unknown): { code?: string; text?: string } {
  if (!json || typeof json !== 'object') return {}
  const j = json as Record<string, unknown>
  const err = j.error
  const nested = err && typeof err === 'object' ? (err as Record<string, unknown>) : undefined
  const pick = (v: unknown): string | undefined => (typeof v === 'string' && /^[\w.:-]{1,80}$/.test(v) ? v : undefined)
  const code = pick(nested?.code) ?? pick(typeof err === 'string' ? err : undefined) ?? pick(j.code) ?? pick(nested?.type)
  const words = [j.error_description, nested?.message, j.message, j.detail].find((v): v is string => typeof v === 'string' && v.trim().length > 0)
  return { ...(code ? { code } : {}), ...(words ? { text: clip(scrubDiag(words), 160) } : {}) }
}

// ---- one attempt -----------------------------------------------------------------------------------------------------------------

let attemptSeq = 0

export class SignInTrace {
  readonly attempt: DiagAttempt
  private dropped = 0

  constructor(
    flow: SubscriptionId,
    kind: DiagKind,
    private readonly now: () => number,
    private readonly onChange?: (a: DiagAttempt) => void,
  ) {
    this.attempt = { id: `${now()}-${++attemptSeq}`, flow, kind, startedAt: now(), outcome: 'running', steps: [] }
  }

  /** One step. `facts` are already facts (booleans, lengths, hosts); the note is scrubbed and clipped anyway. */
  step(step: string, facts: { host?: string; status?: number; code?: string; note?: string } = {}): void {
    const next: DiagStep = {
      at: this.now(),
      step: stepWords(step),
      ...(facts.host ? { host: facts.host } : {}),
      ...(typeof facts.status === 'number' ? { status: facts.status } : {}),
      ...(facts.code ? { code: clip(scrubDiag(facts.code), 80) } : {}),
      ...(facts.note ? { note: clip(scrubDiag(facts.note)) } : {}),
    }
    // the same thing again (a device sign-in polls every few seconds and is told "not yet" each time): one line with a count, not sixty
    const last = this.attempt.steps.at(-1)
    if (last && last.step === next.step && last.host === next.host && last.status === next.status && last.code === next.code && last.note === next.note) {
      last.repeat = (last.repeat ?? 1) + 1
      last.lastAt = next.at
      this.onChange?.(this.attempt)
      return
    }
    if (this.attempt.steps.length >= MAX_STEPS) {
      this.dropped++
      return
    }
    this.attempt.steps.push(next)
    this.onChange?.(this.attempt)
  }

  end(outcome: Exclude<DiagOutcome, 'running'>, result?: string): void {
    this.attempt.outcome = outcome
    this.attempt.endedAt = this.now()
    if (result) this.attempt.result = clip(scrubDiag(result), 300)
    if (this.dropped > 0) this.attempt.steps.push({ at: this.now(), step: `(${this.dropped} more steps not kept)` })
    this.onChange?.(this.attempt)
  }

  /**
   * A fetch that records every request it makes: method, host, path (no query), status and, for a refusal, the provider's own error code and sentence. Request bodies are
   * never read; a successful answer's body is never read; a refused answer is read from a CLONE (the caller still gets the original, unread).
   */
  fetch(inner: FetchLike): FetchLike {
    return async (input, init) => {
      const method = (init?.method ?? (typeof input === 'object' && 'method' in input ? (input as Request).method : 'GET')).toUpperCase()
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url
      const { host, path } = safeUrl(raw)
      try {
        const res = await inner(input, init)
        let code: string | undefined
        let note: string | undefined
        if (!res.ok) {
          try {
            const facts = errorFacts(JSON.parse(await res.clone().text()))
            code = facts.code
            note = facts.text
          } catch {
            /* not JSON: the status says it */
          }
        }
        this.step(`${method} ${path || '/'}`, { host, status: res.status, ...(code ? { code } : {}), ...(note ? { note } : {}) })
        return res
      } catch (error) {
        const name = error instanceof Error ? error.name : 'Error'
        const cause = (error as { cause?: { code?: string } } | undefined)?.cause?.code
        this.step(`${method} ${path || '/'}`, { host, note: `no answer (${name}${cause ? ` ${cause}` : ''})` })
        throw error
      }
    }
  }
}

// ---- storage ---------------------------------------------------------------------------------------------------------------------

export const diagRowId = (flow: SubscriptionId): string => `diag:${flow}`

export function createDiagStore(store: Store, now: () => number = Date.now) {
  const repo = store.repo<DiagRow & { [k: string]: unknown }>('subscriptions')
  const running = new Map<SubscriptionId, SignInTrace>()

  const read = (flow: SubscriptionId): DiagAttempt[] => {
    try {
      const row = repo.get(diagRowId(flow)) as DiagRow | undefined
      return Array.isArray(row?.attempts) ? row!.attempts : []
    } catch {
      return []
    }
  }
  const write = (flow: SubscriptionId, attempts: DiagAttempt[]): void => {
    try {
      repo.put({ id: diagRowId(flow), attempts: attempts.slice(-MAX_ATTEMPTS), updatedAt: now() })
    } catch {
      /* a diagnostics record must never break a sign-in */
    }
  }

  return {
    /** Starts an attempt. It is written when it ends, and also on every step of a sign-in, so a record exists even if the app is closed mid-way. */
    begin(flow: SubscriptionId, kind: DiagKind): SignInTrace {
      const trace = new SignInTrace(flow, kind, now, (a) => {
        // a step in a running attempt: keep the stored record current (the person may open the details while it waits)
        const rest = read(flow).filter((x) => x.id !== a.id)
        write(flow, [...rest, a])
      })
      running.set(flow, trace)
      return trace
    },
    /** The last attempts of a flow, oldest first. */
    attempts: read,
    /** Stores a finished attempt that was not recorded while it ran (a refresh that failed). */
    keep(attempt: DiagAttempt): void {
      write(attempt.flow, [...read(attempt.flow), attempt])
    },
    /** A short list of the steps of "use" (a refused request after sign-in): appended to one long-lived `use` attempt per flow, 40 steps at most. */
    use(flow: SubscriptionId, step: string, facts: { host?: string; status?: number; code?: string; note?: string }): void {
      const all = read(flow)
      let a = all.find((x) => x.kind === 'use')
      if (!a) {
        a = { id: `use-${flow}`, flow, kind: 'use', startedAt: now(), outcome: 'running', steps: [] }
        all.push(a)
      }
      a.steps = [...a.steps, { at: now(), step: stepWords(step),...(facts.host ? { host: facts.host } : {}), ...(typeof facts.status === 'number' ? { status: facts.status } : {}), ...(facts.code ? { code: clip(scrubDiag(facts.code), 80) } : {}), ...(facts.note ? { note: clip(scrubDiag(facts.note)) } : {}) }].slice(-40)
      write(flow, all)
    },
    forget(flow: SubscriptionId): void {
      try {
        repo.delete(diagRowId(flow))
      } catch {
        /* nothing to forget */
      }
    },
  }
}

export type DiagStore = ReturnType<typeof createDiagStore>

// ---- text for the person (and for "Copy") -----------------------------------------------------------------------------------------

const pad = (n: number, w = 2): string => String(n).padStart(w, '0')
const clock = (ms: number): string => {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}
const dateOf = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** What the "Sign-in details" view shows and Copy copies. Plain text, one line per step; no secret can be in it (see the top of this file). */
export function renderDiagnostics(flowName: string, attempts: DiagAttempt[], app: { name: string; version?: string; platform?: string } = { name: 'Acira' }): string {
  const head = [`${app.name}${app.version ? ` ${app.version}` : ''}${app.platform ? ` on ${app.platform}` : ''}`, `Sign-in details for ${flowName}. Kept on this computer. No password, token or code is ever written here.`]
  if (attempts.length === 0) return [...head, '', 'Nothing has been recorded yet. Try signing in, then open this again.'].join('\n')
  const blocks = attempts.map((a, i) => {
    const t0 = a.startedAt
    const title = `Attempt ${i + 1} (${a.kind}) on ${dateOf(t0)} at ${clock(t0)}: ${a.outcome}${a.endedAt ? ` after ${((a.endedAt - t0) / 1000).toFixed(1)} s` : ''}`
    const lines = a.steps.map((s) => {
      const off = `+${((s.at - t0) / 1000).toFixed(1)}s`.padEnd(8)
      const bits = [s.host ? `[${s.host}]` : '', s.status !== undefined ? `HTTP ${s.status}` : '', s.code ? `code=${s.code}` : '', s.note ?? '', s.repeat && s.repeat > 1 ? `x${s.repeat} until +${(((s.lastAt ?? s.at) - t0) / 1000).toFixed(1)}s` : ''].filter(Boolean)
      return `  ${off} ${s.step}${bits.length ? `  ${bits.join('  ')}` : ''}`
    })
    return [title, ...lines, ...(a.result ? [`  Result: ${a.result}`] : [])].join('\n')
  })
  return [...head, '', ...blocks.flatMap((b) => [b, ''])].join('\n').trimEnd()
}
