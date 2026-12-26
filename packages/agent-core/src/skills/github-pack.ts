// SPDX-License-Identifier: AGPL-3.0-only
// Skill packs from GitHub: the person pastes a repository address, Acira fetches the pack, SHOWS what is in it, and only after the person picks
// a skill and reads the usual review card is anything stored. A pack is somebody else's text, so it is untrusted all the way:
//   * one host family only: github.com addresses in, api.github.com + raw.githubusercontent.com out. No redirect is followed, no other URL is
//     ever requested, no credentials are sent, private repositories are simply "not found";
//   * the branch is resolved ONCE to a commit id and every file is fetched at that id: what the person saw is what is reviewed and saved,
//     whatever the branch does next. The id is shown on the review card;
//   * hard limits (files, bytes per file, bytes in total, time) so a pack cannot flood the app;
//   * nothing is executed or installed: only two kinds of files are even read: Acira skill files (*.acira-skill.json) and Agent Skills
//     (SKILL.md: its text becomes the task of an Acira skill; scripts and other files next to it are ignored and counted);
//   * the text goes through the SAME review as a file the person picked (skills/share.ts: hidden characters, role tags, instruction-shaped
//     phrases that need an explicit "I read it", posture never skip-confirmations) and, for a pack, every pre-approval (an Allow rule) is
//     removed first: a pack from the internet never pre-approves anything. Blocks and Asks are kept (they only make Acira stricter).

import { randomUUID } from 'node:crypto'
import { sanitizeText } from '../mcp/text'
import { MAX_SKILL_FILE_BYTES, SKILL_FILE_FORMAT, SKILL_FILE_VERSION } from './share'

export class PackError extends Error {
  constructor(
    readonly code: 'bad_url' | 'not_found' | 'rate_limited' | 'too_large' | 'network' | 'empty' | 'unknown_pack' | 'invalid',
    message: string,
  ) {
    super(message)
    this.name = 'PackError'
  }
}

export type PackFetch = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal; redirect: 'error' | 'manual' | 'follow' },
) => Promise<Response>

export const PACK_LIMITS = {
  /** Skills listed from one pack (the rest are counted as skipped). */
  maxSkills: 30,
  /** Tree entries examined. */
  maxTreeEntries: 20_000,
  /** One Acira skill file (same ceiling as an imported file). */
  maxJsonBytes: MAX_SKILL_FILE_BYTES,
  /** One SKILL.md. */
  maxMarkdownBytes: 100_000,
  /** Everything downloaded for one pack. */
  maxTotalBytes: 2_000_000,
  requestMs: 15_000,
  totalMs: 60_000,
  /** Packs kept for review, and for how long. */
  keepPacks: 3,
  keepMs: 30 * 60 * 1000,
} as const

const API = 'https://api.github.com'
const RAW = 'https://raw.githubusercontent.com'
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/
const REF_RE = /^[A-Za-z0-9._-]{1,100}$/
const SEGMENT_RE = /^[A-Za-z0-9._ -]{1,100}$/
const SHA_RE = /^[0-9a-f]{40}$/

export interface PackSource {
  owner: string
  repo: string
  /** A branch, tag or commit id as typed (one path segment); absent: the default branch. */
  ref?: string
  /** A folder inside the repository. */
  path?: string
}

/**
 * github.com/<owner>/<repo>[/tree/<ref>[/<folder>]], with or without https://, or <owner>/<repo>. Anything else is refused: another host,
 * another scheme, a port, credentials in the address. (A branch name containing "/" cannot be told apart from a folder here: use its commit id.)
 */
export function parsePackUrl(input: string): PackSource {
  const bad = (m: string) => new PackError('bad_url', m)
  let text = String(input ?? '').trim()
  if (!text || text.length > 300) throw bad('Paste the address of a GitHub repository, like https://github.com/owner/repo.')
  if (/[\u0000-\u001f\u007f\\\s]/.test(text)) throw bad('That is not a GitHub repository address.')
  let parts: string[]
  if (/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(text)) {
    parts = text.split('/')
  } else {
    if (!/^https?:\/\//i.test(text)) text = `https://${text}`
    let u: URL
    try {
      u = new URL(text)
    } catch {
      throw bad('That is not a GitHub repository address.')
    }
    if (u.protocol !== 'https:') throw bad('Only https://github.com addresses work here.')
    if (u.hostname.toLowerCase() !== 'github.com' && u.hostname.toLowerCase() !== 'www.github.com') throw bad('Only github.com addresses work here.')
    if (u.username || u.password || u.port) throw bad('That is not a plain GitHub repository address.')
    parts = u.pathname.split('/').filter(Boolean)
  }
  const [owner, repoRaw, kind, ref, ...rest] = parts
  if (!owner || !repoRaw || !OWNER_RE.test(owner)) throw bad('That is not a GitHub repository address.')
  const repo = repoRaw.replace(/\.git$/i, '')
  if (!REPO_RE.test(repo) || repo === '.' || repo === '..') throw bad('That is not a GitHub repository address.')
  if (kind === undefined) return { owner, repo }
  if (kind !== 'tree' || !ref || !REF_RE.test(ref)) throw bad('Use the repository address, or one of its folders (…/tree/<branch>/<folder>).')
  if (rest.length > 8 || rest.some((s) => !SEGMENT_RE.test(s) || s === '.' || s === '..')) throw bad('That folder address is not valid.')
  return { owner, repo, ref, ...(rest.length ? { path: rest.join('/') } : {}) }
}

export interface PackSkillEntry {
  /** Path inside the repository: the key for `review`. */
  path: string
  kind: 'acira' | 'skill_md'
  /** Cleaned of hidden characters and role tags, bounded: it comes from the pack. */
  name: string
  description: string
  bytes: number
}

export interface PackView {
  packId: string
  source: { owner: string; repo: string; ref: string; sha: string; path?: string }
  skills: PackSkillEntry[]
  /** Files that looked like skills but were not listed (over a limit, not valid, too many). */
  skipped: number
  notes: string[]
}

interface StoredFile {
  kind: 'acira' | 'skill_md'
  text: string
}
interface StoredPack {
  source: PackView['source']
  files: Map<string, StoredFile>
  at: number
}

export interface PackReview {
  /** A skill file (JSON) for SkillService.importReview. */
  text: string
  /** Shown on the review card before the file's own notes. */
  notes: string[]
  /** Pre-approvals removed from the pack's own rules. */
  droppedAllowRules: number
  source: PackView['source'] & { path: string }
}

export interface GithubPacksOptions {
  fetch?: PackFetch
  now?: () => number
  newId?: () => string
}

const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1)
const dirName = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')

/** `---\nname: x\ndescription: y\n---\nbody`: just the two scalars Acira needs; nothing is evaluated. */
export function parseSkillMarkdown(text: string): { name?: string; description?: string; body: string } {
  const m = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  if (!m) return { body: text }
  const front = m[1]!
  const scalar = (key: string): string | undefined => {
    const line = new RegExp(`^${key}[ \\t]*:[ \\t]*(.*)$`, 'm').exec(front)?.[1]
    if (line === undefined) return undefined
    const t = line.trim()
    if (t.startsWith('"')) {
      const q = /^"((?:[^"\\]|\\.)*)"/.exec(t)
      if (q) {
        try {
          return JSON.parse(`"${q[1]}"`) as string
        } catch {
          return q[1]
        }
      }
    }
    if (t.startsWith("'")) {
      const q = /^'((?:[^']|'')*)'/.exec(t)
      if (q) return q[1]!.replace(/''/g, "'")
    }
    return t || undefined
  }
  return { name: scalar('name'), description: scalar('description'), body: text.slice(m[0].length) }
}

export class GithubPacks {
  private readonly fetchImpl: PackFetch
  private readonly now: () => number
  private readonly newId: () => string
  private readonly packs = new Map<string, StoredPack>()

  constructor(o: GithubPacksOptions = {}) {
    this.fetchImpl = o.fetch ?? ((url, init) => fetch(url, init))
    this.now = o.now ?? Date.now
    this.newId = o.newId ?? (() => `pack_${randomUUID()}`)
  }

  /** Fetches and lists a pack. Nothing is stored in Acira's skills; the texts are held here until the person reviews one. */
  async fetchPack(url: string, external?: AbortSignal): Promise<PackView> {
    const src = parsePackUrl(url)
    const total = new AbortController()
    const timer = setTimeout(() => total.abort(), PACK_LIMITS.totalMs)
    const onAbort = () => total.abort()
    external?.addEventListener('abort', onAbort, { once: true })
    try {
      return await this.run(src, total.signal)
    } finally {
      clearTimeout(timer)
      external?.removeEventListener('abort', onAbort)
    }
  }

  private async get(url: string, accept: string, signal: AbortSignal, maxBytes: number): Promise<{ status: number; body: string }> {
    const ac = new AbortController()
    const t = setTimeout(() => ac.abort(), PACK_LIMITS.requestMs)
    const onAbort = () => ac.abort()
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      let res: Response
      try {
        res = await this.fetchImpl(url, { headers: { Accept: accept, 'User-Agent': 'Acira-browser', 'X-GitHub-Api-Version': '2022-11-28' }, signal: ac.signal, redirect: 'error' })
      } catch {
        throw new PackError('network', signal.aborted ? 'Fetching the pack took too long.' : 'Acira could not reach GitHub. Check your connection and try again.')
      }
      if (res.status === 403 || res.status === 429) {
        if (res.headers.get('x-ratelimit-remaining') === '0' || res.status === 429) throw new PackError('rate_limited', 'GitHub is limiting requests from this computer for now. Try again in a while.')
        throw new PackError('not_found', 'GitHub refused that request. Only public repositories work here.')
      }
      if (res.status === 404 || res.status === 401) return { status: 404, body: '' }
      if (res.status < 200 || res.status >= 300) throw new PackError('network', `GitHub answered with an error (${res.status}).`)
      const len = Number(res.headers.get('content-length'))
      if (Number.isFinite(len) && len > maxBytes) throw new PackError('too_large', 'A file in that pack is too large.')
      return { status: res.status, body: await readCapped(res, maxBytes) }
    } finally {
      clearTimeout(t)
      signal.removeEventListener('abort', onAbort)
    }
  }

  private async run(src: PackSource, signal: AbortSignal): Promise<PackView> {
    const { owner, repo } = src
    const notFound = () => new PackError('not_found', 'Acira could not find that public repository (or that branch or folder).')

    // 1. the branch -> ONE commit id; everything below is read at that id
    const refPath = src.ref && SHA_RE.test(src.ref) ? src.ref : src.ref ? encodeURIComponent(src.ref) : 'HEAD'
    const c = await this.get(`${API}/repos/${owner}/${repo}/commits/${refPath}`, 'application/vnd.github+json', signal, 2_000_000)
    if (c.status === 404) throw notFound()
    let sha: unknown
    try {
      sha = (JSON.parse(c.body) as { sha?: unknown }).sha
    } catch {
      throw new PackError('invalid', 'GitHub sent something Acira could not read.')
    }
    if (typeof sha !== 'string' || !SHA_RE.test(sha)) throw new PackError('invalid', 'GitHub sent something Acira could not read.')

    // 2. the file list at that commit
    const t = await this.get(`${API}/repos/${owner}/${repo}/git/trees/${sha}?recursive=1`, 'application/vnd.github+json', signal, 8_000_000)
    if (t.status === 404) throw notFound()
    let tree: Array<{ path?: unknown; type?: unknown; size?: unknown }>
    let truncated = false
    try {
      const j = JSON.parse(t.body) as { tree?: unknown; truncated?: unknown }
      tree = Array.isArray(j.tree) ? (j.tree as typeof tree) : []
      truncated = j.truncated === true
    } catch {
      throw new PackError('invalid', 'GitHub sent something Acira could not read.')
    }

    const prefix = src.path ?? ''
    const notes: string[] = []
    const candidates: Array<{ path: string; kind: 'acira' | 'skill_md'; size: number }> = []
    let skipped = 0
    let other = 0
    let seen = 0
    for (const e of tree) {
      if (++seen > PACK_LIMITS.maxTreeEntries) {
        notes.push('The repository is very large: only part of it was searched.')
        break
      }
      if (e.type !== 'blob' || typeof e.path !== 'string' || e.path.length > 400 || /[\u0000-\u001f\u007f\\]/.test(e.path)) continue
      if (prefix && e.path !== prefix && !e.path.startsWith(`${prefix}/`)) continue
      const base = baseName(e.path)
      const size = typeof e.size === 'number' ? e.size : 0
      if (base === 'SKILL.md') candidates.push({ path: e.path, kind: 'skill_md', size })
      else if (/\.acira-skill\.json$/.test(base)) candidates.push({ path: e.path, kind: 'acira', size })
      else other++
    }
    if (truncated) notes.push('GitHub cut the file list of this repository short: some skills may not be shown.')
    candidates.sort((a, b) => (a.path < b.path ? -1 : 1))

    // 3. fetch the candidates (bounded), pinned to the commit
    const files = new Map<string, StoredFile>()
    const skills: PackSkillEntry[] = []
    let bytes = 0
    let next = 0
    const picked = candidates.slice(0, PACK_LIMITS.maxSkills)
    skipped += Math.max(0, candidates.length - picked.length)
    const worker = async () => {
      for (;;) {
        const i = next++
        const cand = picked[i]
        if (!cand) return
        const cap = cand.kind === 'acira' ? PACK_LIMITS.maxJsonBytes : PACK_LIMITS.maxMarkdownBytes
        if (cand.size > cap) {
          skipped++
          continue
        }
        if (bytes + cand.size > PACK_LIMITS.maxTotalBytes) {
          skipped++
          continue
        }
        let got: { status: number; body: string }
        try {
          got = await this.get(`${RAW}/${owner}/${repo}/${sha}/${cand.path.split('/').map(encodeURIComponent).join('/')}`, 'text/plain', signal, cap)
        } catch (e) {
          if (e instanceof PackError && (e.code === 'too_large' || e.code === 'network') && !signal.aborted) {
            skipped++
            continue
          }
          throw e
        }
        if (got.status === 404) {
          skipped++
          continue
        }
        bytes += got.body.length
        if (bytes > PACK_LIMITS.maxTotalBytes) {
          skipped++
          continue
        }
        const entry = this.describe(cand.path, cand.kind, got.body, repo)
        if (!entry) {
          skipped++
          continue
        }
        files.set(cand.path, { kind: cand.kind, text: got.body })
        skills.push(entry)
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()])
    skills.sort((a, b) => (a.path < b.path ? -1 : 1))
    if (skills.length === 0) throw new PackError('empty', 'No skills were found in that repository. Acira reads files named SKILL.md and *.acira-skill.json.')
    if (other > 0 && skills.some((s) => s.kind === 'skill_md')) notes.push('Only the SKILL.md text is used: scripts and other files next to an Agent Skill are never read, saved or run.')

    const source = { owner, repo, ref: src.ref ?? 'default branch', sha, ...(src.path ? { path: src.path } : {}) }
    const packId = this.newId()
    this.packs.set(packId, { source, files, at: this.now() })
    this.prune()
    return { packId, source, skills, skipped, notes }
  }

  /** What the list shows for one file, or undefined when it is not a usable skill. */
  private describe(filePath: string, kind: 'acira' | 'skill_md', text: string, repo: string): PackSkillEntry | undefined {
    const bytes = text.length
    if (kind === 'acira') {
      let j: any
      try {
        j = JSON.parse(text)
      } catch {
        return undefined
      }
      if (!j || typeof j !== 'object' || j.format !== SKILL_FILE_FORMAT || j.version !== SKILL_FILE_VERSION || typeof j.skill !== 'object' || j.skill === null || typeof j.skill.prompt !== 'string') return undefined
      const name = sanitizeText(j.skill.name, { max: 60 }) || sanitizeText(baseName(filePath).replace(/\.acira-skill\.json$/, ''), { max: 60 })
      return { path: filePath, kind, name, description: sanitizeText(j.skill.description ?? '', { max: 200 }), bytes }
    }
    const md = parseSkillMarkdown(text)
    if (!md.body.trim()) return undefined
    const folder = baseName(dirName(filePath)) || repo
    const name = sanitizeText(md.name || folder, { max: 60 })
    const firstLine = md.body.split(/\r?\n/).map((l) => l.replace(/^#+\s*/, '').trim()).find((l) => l.length > 0) ?? ''
    return { path: filePath, kind, name: name || 'Skill', description: sanitizeText(md.description || firstLine, { max: 200 }), bytes }
  }

  private prune() {
    const cutoff = this.now() - PACK_LIMITS.keepMs
    for (const [id, p] of [...this.packs]) if (p.at < cutoff) this.packs.delete(id)
    for (const id of [...this.packs.keys()].slice(0, Math.max(0, this.packs.size - PACK_LIMITS.keepPacks))) this.packs.delete(id)
  }

  /** The text of one skill of a fetched pack, as a skill file for the ordinary import review. Fetches nothing. */
  review(packId: string, filePath: string): PackReview {
    this.prune()
    const pack = this.packs.get(packId)
    const file = pack?.files.get(filePath)
    if (!pack || !file) throw new PackError('unknown_pack', 'That pack is no longer open. Fetch it again.')
    const notes: string[] = [`From github.com/${pack.source.owner}/${pack.source.repo} at commit ${pack.source.sha.slice(0, 12)}, file ${filePath}. Anyone can publish a pack: read it before you save it.`]
    let dropped = 0
    let text: string
    if (file.kind === 'acira') {
      let j: any
      try {
        j = JSON.parse(file.text)
      } catch {
        throw new PackError('invalid', 'That skill file is damaged.')
      }
      if (Array.isArray(j?.skill?.rules)) {
        const before = j.skill.rules.length
        j.skill.rules = j.skill.rules.filter((r: any) => r && typeof r === 'object' && r.decision !== 'allow')
        dropped = before - j.skill.rules.length
      }
      if (dropped > 0) notes.push(`${dropped} pre-approval${dropped === 1 ? ' was' : 's were'} removed: a pack from the internet never pre-approves anything. Acira asks as usual.`)
      text = JSON.stringify(j)
    } else {
      const md = parseSkillMarkdown(file.text)
      const folder = baseName(dirName(filePath)) || pack.source.repo
      const body = md.body.trim()
      notes.push('This is an Agent Skill (SKILL.md) written for coding agents. Acira runs its text as a browser task: check that it makes sense as one.')
      if (body.length > 8000) notes.push('The instructions are longer than an Acira skill can hold (8000 characters): only the beginning is kept.')
      text = JSON.stringify({
        format: SKILL_FILE_FORMAT,
        version: SKILL_FILE_VERSION,
        skill: { name: md.name || folder, description: md.description ?? '', prompt: body.slice(0, 30_000), posture: 'ask_first' },
      })
    }
    return { text, notes, droppedAllowRules: dropped, source: { ...pack.source, path: filePath } }
  }

  discard(packId: string): void {
    this.packs.delete(packId)
  }

  size(): number {
    return this.packs.size
  }
}

/** The body as text, never more than `max` bytes (a longer one is an error before it is all read). */
async function readCapped(res: Response, max: number): Promise<string> {
  const reader = res.body?.getReader?.()
  if (!reader) {
    const buf = new Uint8Array(await res.arrayBuffer())
    if (buf.byteLength > max) throw new PackError('too_large', 'A file in that pack is too large.')
    return new TextDecoder('utf-8', { fatal: false }).decode(buf)
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => undefined)
      throw new PackError('too_large', 'A file in that pack is too large.')
    }
    chunks.push(value)
  }
  const all = new Uint8Array(size)
  let off = 0
  for (const c of chunks) {
    all.set(c, off)
    off += c.byteLength
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(all)
}
