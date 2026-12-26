// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE control 2: the managed policy file: schema, precedence (stricter of managed and user), live reload, fail-closed, signature.
import { generateKeyPairSync, sign } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkPattern, clampPosture, connectionAllowed, createManagedPolicy, hostOfSite, managedLocations, noManagedPolicy, parseManagedPolicy, siteMatches, stricterMax, type ManagedPolicyService } from '../../src/enterprise/managed-policy'

const dirs: string[] = []
const svcs: ManagedPolicyService[] = []
const tmp = (): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'acira-ent-')); dirs.push(d); return d }
const open = (dir: string, extra: { watch?: boolean; debounceMs?: number; weak?: boolean } = {}): ManagedPolicyService => {
  const s = createManagedPolicy({ locations: managedLocations({ testDir: dir }), watch: extra.watch ?? false, debounceMs: extra.debounceMs ?? 10, weakLocation: () => extra.weak ?? false })
  svcs.push(s)
  return s
}
const put = (dir: string, obj: unknown): string => { const f = path.join(dir, 'managed-policy.json'); fs.writeFileSync(f, typeof obj === 'string' ? obj : JSON.stringify(obj)); return f }
afterEach(() => { for (const s of svcs.splice(0)) s.dispose(); for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

describe('schema', () => {
  it('reads a full policy', () => {
    const r = parseManagedPolicy(JSON.stringify({
      version: 1, strict: true, agent: { allowed: true }, connections: { allow: ['local', 'kind:anthropic'] }, mode: { ceiling: 'read_only' }, sites: { allow: ['*.corp.example'], block: ['social.example'] },
      actions: { block: ['purchase'], ask: ['send_message'] }, vault: { agent: false, mailCodes: false, links: false, cardLimitMinor: 5000 }, recording: 'always', audit: { exportFolder: '/var/acira', maxFileMB: 5, keepFiles: 10 },
      content: { stayLocalSites: ['intranet.example'] }, limits: { actionsPerMinute: 30, runMinutes: 20 }, masking: { categories: { emails: true }, patterns: [{ name: 'Customer', regex: 'CUS-\\d{8}' }] },
    }))
    expect(r.ok).toBe(true)
    if (r.ok) { expect(r.policy.mode.ceiling).toBe('read_only'); expect(r.policy.limits.actionsPerMinute).toBe(30); expect(r.policy.masking.patterns[0]!.name).toBe('Customer') }
  })
  it.each([
    ['not json', '{nope'],
    ['not an object', '[1]'],
    ['no version', '{}'],
    ['actions.allow is not a thing', JSON.stringify({ version: 1, actions: { allow: ['click'] } })],
    ['unknown action class', JSON.stringify({ version: 1, actions: { block: ['teleport'] } })],
    ['bad ceiling', JSON.stringify({ version: 1, mode: { ceiling: 'yolo' } })],
    ['negative limit', JSON.stringify({ version: 1, limits: { actionsPerTask: -1 } })],
    ['string for a boolean', JSON.stringify({ version: 1, agent: { allowed: 'yes' } })],
    ['nested repeat pattern', JSON.stringify({ version: 1, masking: { patterns: [{ name: 'x', regex: '(a+)+$' }] } })],
    ['invalid pattern', JSON.stringify({ version: 1, masking: { patterns: [{ name: 'x', regex: '(' }] } })],
    ['bad recording', JSON.stringify({ version: 1, recording: 'sometimes' })],
  ])('refuses %s', (_n, text) => { expect(parseManagedPolicy(text as string).ok).toBe(false) })
  it('a newer version is named as such; unknown top-level keys are only a warning', () => {
    const n = parseManagedPolicy(JSON.stringify({ version: 2 }))
    expect(n).toMatchObject({ ok: false, reason: 'newer_version' })
    const w = parseManagedPolicy(JSON.stringify({ version: 1, future: 1 }))
    expect(w.ok && w.warnings.length).toBe(1)
  })
  it('checkPattern accepts a plain pattern', () => { expect(checkPattern({ name: 'Order', regex: 'ORD-\\d+' }, 'p').regex).toBe('ORD-\\d+') })
})

describe('precedence: the stricter of managed and user', () => {
  it('the mode never rises above the ceiling', () => {
    expect(clampPosture('skip_confirmations', 'ask_first')).toBe('ask_first')
    expect(clampPosture('ask_first', 'read_only')).toBe('read_only')
    expect(clampPosture('read_only', 'ask_first')).toBe('read_only')
    expect(clampPosture('ask_first', undefined)).toBe('ask_first')
  })
  it('a number is a ceiling for the person, who may only go lower', () => {
    expect(stricterMax(30, 100)).toBe(30)
    expect(stricterMax(30, 10)).toBe(10)
    expect(stricterMax(undefined, 10)).toBe(10)
    expect(stricterMax(30, undefined)).toBe(30)
  })
  it('allowed connections: local, kind, id, model, a bare kind; an empty list allows none', () => {
    expect(connectionAllowed(['local'], { kind: 'ollama', local: true })).toBe(true)
    expect(connectionAllowed(['local'], { kind: 'openai', local: false })).toBe(false)
    expect(connectionAllowed(['kind:anthropic'], { kind: 'anthropic', local: false })).toBe(true)
    expect(connectionAllowed(['anthropic'], { kind: 'anthropic', local: false })).toBe(true)
    expect(connectionAllowed(['model:claude-*'], { kind: 'anthropic', local: false, model: 'claude-sonnet' })).toBe(true)
    expect(connectionAllowed(['id:work-*'], { kind: 'openai', id: 'work-1', local: false })).toBe(true)
    expect(connectionAllowed([], { kind: 'ollama', local: true })).toBe(false)
    expect(connectionAllowed(undefined, { kind: 'openai', local: false })).toBe(true)
  })
  it('site patterns: a domain covers its subdomains, a wildcard only subdomains', () => {
    expect(siteMatches('example.com', 'https://shop.example.com/cart')).toBe(true)
    expect(siteMatches('example.com', 'https://notexample.com')).toBe(false)
    expect(siteMatches('*.example.com', 'https://example.com')).toBe(false)
    expect(siteMatches('*.example.com', 'https://a.example.com')).toBe(true)
    expect(hostOfSite('https://www.Example.com/x')).toBe('example.com')
  })
})

describe('the service', () => {
  it('no file: nothing is managed and the agent is allowed', () => {
    const s = open(tmp())
    expect(s.snapshot().state).toBe('none')
    expect(s.agentAllowed()).toBe(true)
    expect(s.managedSetting('mode.ceiling')).toBeUndefined()
    expect(noManagedPolicy().agentAllowed()).toBe(true)
  })
  it('reads the file, exposes managedSetting, and follows changes and removal', () => {
    const dir = tmp()
    const f = put(dir, { version: 1, vault: { mailCodes: false }, mode: { ceiling: 'ask_first' }, limits: { actionsPerTask: 50 }, masking: { categories: { cards: true } } })
    const s = open(dir)
    expect(s.snapshot().state).toBe('ok')
    expect(s.managedSetting('vault.mailCodes')).toBe(false)
    expect(s.managedSetting('vault.links')).toBeUndefined()
    expect(s.managedSetting('limits.actionsPerTask')).toBe(50)
    expect(s.managedSetting('masking.cards')).toBe(true)
    expect(s.clampPosture('skip_confirmations')).toBe('ask_first')
    const changes: string[] = []
    s.onChange((x) => changes.push(`${x.state}:${x.revision}`))
    fs.writeFileSync(f, JSON.stringify({ version: 1, agent: { allowed: false } }))
    s.reload()
    expect(s.agentAllowed()).toBe(false)
    fs.rmSync(f)
    s.reload()
    expect(s.snapshot().state).toBe('none')
    expect(s.agentAllowed()).toBe(true)
    expect(changes).toEqual(['ok:2', 'none:3'])
  })
  it('sites and actions: blocked sites, an allow-list, forced Ask and Block', () => {
    const dir = tmp()
    put(dir, { version: 1, sites: { allow: ['corp.example'], block: ['bad.corp.example'] }, actions: { block: ['delete'], ask: ['send_message'] } })
    const s = open(dir)
    expect(s.siteBlocked('https://bad.corp.example/x')).toBe(true)
    expect(s.siteBlocked('https://corp.example')).toBe(false)
    expect(s.siteOffAllowList('https://other.example')).toBe(true)
    expect(s.siteOffAllowList('https://a.corp.example')).toBe(false)
    expect(s.actionFloor('delete')).toBe('block')
    expect(s.actionFloor('send_message')).toBe('ask')
    expect(s.actionFloor('click')).toBeUndefined()
  })
  it('an unreadable or malformed file: the last good policy stays unless the policy is strict', () => {
    const dir = tmp()
    const f = put(dir, { version: 1, mode: { ceiling: 'read_only' } })
    const s = open(dir)
    fs.writeFileSync(f, '{broken')
    const snap = s.reload()
    expect(snap.state).toBe('invalid')
    expect(snap.failClosed).toBe(false)
    expect(s.modeCeiling()).toBe('read_only') // the last good policy still holds
    expect(s.agentAllowed()).toBe(true)
    expect(snap.message).toMatch(/last good policy/)
  })
  it('strict: a bad file turns the agent off with a plain message, and a good file brings it back', () => {
    const dir = tmp()
    const f = put(dir, { version: 1, strict: true, mode: { ceiling: 'ask_first' } })
    const s = open(dir)
    fs.writeFileSync(f, '{"strict": true, broken')
    const snap = s.reload()
    expect(snap.failClosed).toBe(true)
    expect(s.agentAllowed()).toBe(false)
    expect(snap.message).toMatch(/agent is off/)
    fs.writeFileSync(f, JSON.stringify({ version: 1, strict: true }))
    expect(s.reload().failClosed).toBe(false)
    expect(s.agentAllowed()).toBe(true)
  })
  it('a strict marker file makes even a first unreadable file fail closed, and a missing file with the marker too', () => {
    const dir = tmp()
    fs.writeFileSync(path.join(dir, 'managed-policy.strict'), '')
    expect(open(dir).snapshot()).toMatchObject({ failClosed: true, reason: 'missing_strict' })
    put(dir, '{no')
    expect(open(dir).agentAllowed()).toBe(false)
  })
  it('agent.allowed = false takes effect on the next read (live)', () => {
    const dir = tmp()
    const f = put(dir, { version: 1 })
    const s = open(dir)
    expect(s.agentAllowed()).toBe(true)
    fs.writeFileSync(f, JSON.stringify({ version: 1, agent: { allowed: false } }))
    s.reload()
    expect(s.agentAllowed()).toBe(false)
  })
  it('agent.background = false is read as the managed setting "agent.background" (Acira never stays running after the last window closes)', () => {
    const dir = tmp()
    const f = put(dir, { version: 1 })
    const s = open(dir)
    expect(s.managedSetting('agent.background')).toBeUndefined()
    fs.writeFileSync(f, JSON.stringify({ version: 1, agent: { background: false } }))
    s.reload()
    expect(s.managedSetting('agent.background')).toBe(false)
  })
  it('weak folder permissions are reported, not hidden', () => {
    const dir = tmp()
    put(dir, { version: 1 })
    expect(open(dir, { weak: true }).snapshot().weakLocation).toBe(true)
    expect(open(dir).snapshot().weakLocation).toBe(false)
  })
  // Beta 15: a watch does not hear at once (macOS starts it a moment after it was asked for), so a change right at the start was only read at the next change or the next start
  const deaf = { on: () => deaf, close: () => undefined } as unknown as fs.FSWatcher
  const openWith = (dir: string, watch: () => fs.FSWatcher, secondLookMs: number): ManagedPolicyService => {
    const s = createManagedPolicy({ locations: managedLocations({ testDir: dir }), watch: true, debounceMs: 5, secondLookMs, weakLocation: () => false, fsApi: { readFileSync: fs.readFileSync, statSync: fs.statSync, existsSync: fs.existsSync, watch: watch as never } })
    svcs.push(s)
    return s
  }
  const strict = { version: 1, mode: { ceiling: 'read_only' } }
  it('a change while the watch is being started is in the first answer: the watch comes first, then the read', () => {
    const dir = tmp()
    put(dir, { version: 1 })
    const s = openWith(dir, () => { put(dir, strict); return deaf }, 60_000)
    expect(s.modeCeiling()).toBe('read_only')
  })
  it('a change the watch did not hear is read by the second look, without another change or a new start', async () => {
    const dir = tmp()
    put(dir, { version: 1 })
    const s = openWith(dir, () => deaf, 30)
    expect(s.modeCeiling()).toBeUndefined()
    const seen = new Promise<string | undefined>((resolve) => { s.onChange((x) => resolve(x.policy?.mode.ceiling)) })
    put(dir, strict)
    expect(await seen).toBe('read_only')
    expect(s.modeCeiling()).toBe('read_only')
  })
  it('a closed service looks no second time', async () => {
    const dir = tmp()
    put(dir, { version: 1 })
    const s = openWith(dir, () => deaf, 20)
    s.dispose()
    put(dir, strict)
    await new Promise((r) => setTimeout(r, 60))
    expect(s.modeCeiling()).toBeUndefined()
  })
  const heard = (dir: string, extra: { debounceMs: number; secondLookMs: number; latestMs?: number }): { s: ManagedPolicyService; event: () => void } => {
    let cb: (ev: string, name: string) => void = () => undefined
    const s = createManagedPolicy({ locations: managedLocations({ testDir: dir }), watch: true, weakLocation: () => false, ...extra, fsApi: { readFileSync: fs.readFileSync, statSync: fs.statSync, existsSync: fs.existsSync, watch: ((_d: string, _o: unknown, l: typeof cb) => { cb = l; return deaf }) as never } })
    svcs.push(s)
    return { s, event: () => cb('change', path.basename(managedLocations({ testDir: dir }).file)) }
  }
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  describe('a policy file that is deleted while Acira runs, as the guide says', () => {
    const KINDS = ['strict', 'key', 'marker', 'plain'] as const
    const make = (kind: (typeof KINDS)[number]) => {
      const dir = path.join(tmp(), 'policy'), l = managedLocations({ testDir: dir })
      const write = (): void => {
        fs.mkdirSync(dir, { recursive: true })
        const body = Buffer.from(JSON.stringify({ version: 1, strict: kind === 'strict', mode: { ceiling: 'read_only' } }))
        if (kind === 'key') { const k = generateKeyPairSync('ed25519'); fs.writeFileSync(l.pubFile, k.publicKey.export({ type: 'spki', format: 'pem' })); fs.writeFileSync(l.sigFile, sign(null, body, k.privateKey).toString('base64')) }
        if (kind === 'marker') fs.writeFileSync(l.strictMarker, '')
        fs.writeFileSync(l.file, body)
      }
      write()
      return { dir, l, write }
    }
    const until = async (ok: () => boolean): Promise<void> => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 25)); expect(ok()).toBe(true) }

    it('strict or with a key: the agent is off, with the way back in one sentence; plain: the policy ends; the file put back is followed at once, no restart', () => {
      for (const kind of KINDS) {
        const { l, write } = make(kind), s = openWith(path.dirname(l.file), () => deaf, 60_000)
        expect(s.modeCeiling()).toBe('read_only')
        fs.rmSync(l.file); s.reload()
        expect([kind, s.agentAllowed(), s.snapshot().reason]).toEqual([kind, kind === 'plain', kind === 'plain' ? 'none' : kind === 'marker' ? 'missing_strict' : 'missing'])
        if (kind === 'strict') expect(s.snapshot().message).toBe('The policy file from your organisation is missing, so the agent is off until the file is back, or until Acira is restarted if the policy was removed on purpose.')
        write(); s.refresh()
        expect([kind, s.agentAllowed(), s.modeCeiling()]).toEqual([kind, true, 'read_only'])
      }
    })
    it('the whole folder deleted, then made again: heard by the real watch both times, whatever was deleted with it', async () => {
      for (const kind of ['strict', 'key'] as const) {
        const { dir, l, write } = make(kind)
        const s = createManagedPolicy({ locations: l, debounceMs: 10, secondLookMs: 60, latestMs: 200, weakLocation: () => false }); svcs.push(s)
        await new Promise((r) => setTimeout(r, 200))
        fs.rmSync(dir, { recursive: true }); await until(() => !s.agentAllowed())
        write(); await until(() => s.agentAllowed() && s.modeCeiling() === 'read_only')
        fs.renameSync(dir, dir + '-away'); await until(() => !s.agentAllowed())
        fs.renameSync(dir + '-away', dir); await until(() => s.agentAllowed())
      }
    })
    it('N-2: a disk that keeps no birth time (it follows the change time) does not make the watch start again and again; another inode, or the seconds gone, still does', () => {
      const dir = tmp(), file = path.join(dir, 'managed-policy.json'), l = managedLocations({ testDir: dir })
      let clock = 1_000_000, ino = 7, birth = 1
      const watches: string[] = []
      const fsApi = {
        readFileSync: ((f: string, o?: unknown) => fs.readFileSync(f, o as BufferEncoding)) as typeof fs.readFileSync,
        existsSync: fs.existsSync,
        statSync: ((f: string, o?: unknown) => (f === dir ? ({ dev: 1, ino, birthtimeMs: birth, mtimeMs: 1, size: 0, isFile: () => false } as unknown as fs.Stats) : fs.statSync(f, o as fs.StatOptions))) as typeof fs.statSync,
        watch: ((p: fs.PathLike) => { watches.push(String(p)); return { close() {}, on() { return this }, unref() {} } as unknown as fs.FSWatcher }) as typeof fs.watch,
      }
      fs.writeFileSync(file, JSON.stringify({ version: 1 }))
      const s = createManagedPolicy({ locations: l, watch: true, now: () => clock, fsApi, weakLocation: () => false }); svcs.push(s)
      const armed = (): number => watches.length
      const first = armed()
      expect(first).toBeGreaterThan(0)
      for (let i = 0; i < 4; i++) { birth += 1000; clock += 900; s.refresh() }
      expect(armed(), 'the birth time only drifted, within a few seconds: not another folder').toBe(first)
      birth += 1000; clock += 6000; s.refresh()
      expect(armed(), 'the same inode with another birth time after the seconds: a folder made again').toBeGreaterThan(first)
      const second = armed()
      ino = 8; clock += 100; s.refresh()
      expect(armed(), 'another inode at once').toBeGreaterThan(second)
    })
    it('N-2b: a folder deleted and made again within the five seconds with the SAME inode (Linux does that) is heard by the next task start AND by a later look of the running Acira, not only after a restart', async () => {
      const { vi } = await import('vitest')
      vi.useFakeTimers()
      try {
        const dir = tmp(), file = path.join(dir, 'managed-policy.json'), l = managedLocations({ testDir: dir })
        let birth = 1
        const watches: string[] = []
        const fsApi = {
          readFileSync: ((f: string, o?: unknown) => fs.readFileSync(f, o as BufferEncoding)) as typeof fs.readFileSync,
          existsSync: fs.existsSync,
          statSync: ((f: string, o?: unknown) => (f === dir ? ({ dev: 1, ino: 7, birthtimeMs: birth, mtimeMs: 1, size: 0, isFile: () => false } as unknown as fs.Stats) : fs.statSync(f, o as fs.StatOptions))) as typeof fs.statSync,
          watch: ((p: fs.PathLike) => { watches.push(String(p)); return { close() {}, on() { return this }, unref() {} } as unknown as fs.FSWatcher }) as typeof fs.watch,
        }
        fs.writeFileSync(file, JSON.stringify({ version: 1, agent: { allowed: false } }))
        const s = createManagedPolicy({ locations: l, watch: true, now: () => Date.now(), fsApi, weakLocation: () => false }); svcs.push(s)
        const first = watches.length
        expect(first).toBeGreaterThan(0)
        expect(s.agentAllowed()).toBe(false)
        // deleted and made again a moment later, same inode, a new birth time, with a different policy; the old watch hangs on the deleted folder and hears nothing
        vi.advanceTimersByTime(1000); birth = 2
        fs.writeFileSync(file, JSON.stringify({ version: 1, agent: { allowed: true } }))
        s.refresh()   // the next task start: the file is read at once
        expect(s.agentAllowed()).toBe(true)
        expect(watches.length, 'not yet: the same folder as far as the first seconds can tell').toBe(first)
        // no more looks from anybody: only time passes
        vi.advanceTimersByTime(6000)
        expect(watches.length, 'one more look when the five seconds are over: the watch is set up again once').toBeGreaterThan(first)
        const second = watches.length
        vi.advanceTimersByTime(60_000)
        expect(watches.length, 'and then quiet').toBe(second)
      } finally { vi.useRealTimers() }
    })
    it('moveTo: ONE service moves to the file a later answer names; the object the running agent holds hears it (agent off, a blocked site), same file again moves nothing', () => {
      // a core made while the question failed: the default folder holds nothing
      const first = tmp(), second = tmp(), third = tmp()
      const a = createManagedPolicy({ locations: managedLocations({ testDir: first }), watch: false, weakLocation: () => false }); svcs.push(a)
      const held = a   // what compose.ts keeps for as long as the core lives
      const heard: string[] = []
      held.onChange((snap) => heard.push(`${snap.state}:${snap.file}`))
      expect(held.agentAllowed()).toBe(true)
      expect(held.siteBlocked('https://bank.example/')).toBe(false)
      // (c) the same file again: nothing moves, nothing is heard
      held.moveTo(managedLocations({ testDir: first }))
      expect(heard).toEqual([])
      // (a) the answer names a file with agent.allowed = false
      put(second, { version: 1, agent: { allowed: false }, sites: { block: ['bank.example'] } })
      const snap = held.moveTo(managedLocations({ testDir: second }), {})
      expect(snap.file).toBe(path.join(second, 'managed-policy.json'))
      expect(held.agentAllowed(), 'the SAME object says no').toBe(false)
      expect(heard.length, 'onChange fired once').toBe(1)
      expect(heard[0]).toMatch(/^ok:/)
      // (b) the blocked site, on the object the core holds
      expect(held.siteBlocked('https://bank.example/')).toBe(true)
      expect(held.snapshot().file).toBe(path.join(second, 'managed-policy.json'))
      // the same file again once more: quiet
      held.moveTo(managedLocations({ testDir: second }))
      expect(heard.length).toBe(1)
      // a move to a folder with nothing: what it knew of the old file is forgotten (no "missing", no old policy)
      const empty = held.moveTo(managedLocations({ testDir: third }), {})
      expect(empty.state).toBe('none')
      expect(held.agentAllowed()).toBe(true)
      expect(held.siteBlocked('https://bank.example/')).toBe(false)
      expect(heard.length, 'the change back is heard too').toBe(2)
    })
    it('moveTo: the watch follows the new folder (a change there is heard), and a disposed service does not move', async () => {
      const first = tmp(), second = tmp()
      put(second, { version: 1, agent: { allowed: true } })
      const s = createManagedPolicy({ locations: managedLocations({ testDir: first }), watch: true, debounceMs: 10, secondLookMs: 60, latestMs: 200, weakLocation: () => false }); svcs.push(s)
      s.moveTo(managedLocations({ testDir: second }), {})
      await new Promise((r) => setTimeout(r, 200))
      put(second, { version: 1, agent: { allowed: false } })
      await until(() => !s.agentAllowed())
      const d = createManagedPolicy({ locations: managedLocations({ testDir: first }), watch: false, weakLocation: () => false })
      d.dispose()
      expect(d.moveTo(managedLocations({ testDir: second })).file).toBe(path.join(first, 'managed-policy.json'))
    })
    it('the service that comes after it in the same Acira knows it (the agent going off takes its service with it); a new start of Acira does not, also with a forgotten key', () => {
      for (const kind of ['strict', 'key'] as const) {
        const { l, write } = make(kind), memory = {}
        const next = (m: object = memory): ManagedPolicyService => { const s = createManagedPolicy({ locations: l, memory: m, watch: false, weakLocation: () => false }); svcs.push(s); return s }
        const first = next(); fs.rmSync(l.file); first.reload(); first.dispose()
        expect([kind, next().agentAllowed()]).toEqual([kind, false])
        expect([kind, next({}).snapshot().state]).toEqual([kind, 'none'])
        write(); expect([kind, next().agentAllowed()]).toEqual([kind, true])
      }
    })
    it('a policy that stops being strict, and whose key is gone, ends like a plain one', () => {
      const { l } = make('strict'), s = openWith(path.dirname(l.file), () => deaf, 60_000)
      fs.writeFileSync(l.file, JSON.stringify({ version: 1 })); s.reload()
      fs.rmSync(l.file); s.reload()
      expect(s.snapshot()).toMatchObject({ state: 'none', failClosed: false })
    })
    it('a new service in the moment of a save (deleted, then written) does not switch the agent off; when the file stays gone, it does', () => {
      const { l } = make('strict'), memory = {}
      let t = 1_000_000
      const next = (): ManagedPolicyService => { const s = createManagedPolicy({ locations: l, memory, watch: false, now: () => t, weakLocation: () => false }); svcs.push(s); return s }
      next(); fs.rmSync(l.file)
      expect([next().agentAllowed(), next().modeCeiling()]).toEqual([true, 'read_only'])
      t += 1000; expect(next().agentAllowed()).toBe(false)
      t += 10; expect(next().agentAllowed()).toBe(false)
    })
  })
  it('a file that cannot be used at the start and is not strict: nobody is told that a last good policy is kept, there is none', () => {
    const dir = tmp()
    fs.writeFileSync(managedLocations({ testDir: dir }).file, '{ "version": 1, half')
    const s = openWith(dir, () => deaf, 60_000).snapshot()
    expect(s.failClosed).toBe(false)
    expect(s.message).toBe('The policy file from your organisation is not valid, so none of its rules apply.')
  })
  it('a watch that could not be set up is tried again when the next task starts', () => {
    const dir = tmp()
    put(dir, { version: 1 })
    let tries = 0
    const s = openWith(dir, () => { if (++tries === 1) throw new Error('EMFILE'); return deaf }, 60_000)
    s.refresh(); expect(tries).toBe(2)
    s.refresh(); expect(tries).toBe(2)
  })
  it('a folder that is touched all the time does not put the read off for ever', async () => {
    const dir = tmp()
    put(dir, { version: 1 })
    const { s, event } = heard(dir, { debounceMs: 60_000, secondLookMs: 60_000, latestMs: 60 })
    put(dir, strict)
    for (let i = 0; i < 12; i++) { event(); await wait(10) }
    expect(s.modeCeiling()).toBe('read_only')
  })
  it('a file that is gone for a moment (deleted, then written) does not switch the policy off, not even when the new one cannot be read', async () => {
    const dir = tmp()
    const f = put(dir, strict)
    const { s, event } = heard(dir, { debounceMs: 1, secondLookMs: 150 })
    await wait(200) // the second look of the start is over
    fs.rmSync(f); event(); await wait(30)
    expect(s.modeCeiling()).toBe('read_only')
    fs.writeFileSync(f, '{ half a fi'); event(); await wait(30)
    expect(s.snapshot().state).toBe('invalid')
    expect(s.modeCeiling()).toBe('read_only')
    await wait(200)
    expect(s.modeCeiling()).toBe('read_only')
  })
  it('a file that stays gone stops applying at the second look', async () => {
    const dir = tmp()
    const f = put(dir, strict)
    const { s, event } = heard(dir, { debounceMs: 1, secondLookMs: 60 })
    await wait(90)
    fs.rmSync(f); event(); await wait(20)
    expect(s.modeCeiling()).toBe('read_only')
    await wait(120)
    expect(s.snapshot().state).toBe('none')
  })
  it('reloads by itself when the file changes (event driven)', async () => {
    const dir = tmp()
    const f = put(dir, { version: 1 })
    const s = open(dir, { watch: true, debounceMs: 20 })
    const seen = new Promise<void>((resolve) => { s.onChange((x) => { if (x.policy?.mode.ceiling === 'read_only') resolve() }) })
    fs.writeFileSync(f, JSON.stringify({ version: 1, mode: { ceiling: 'read_only' } }))
    await Promise.race([seen, new Promise((_r, rej) => setTimeout(() => rej(new Error('the watcher did not fire')), 4000))])
    expect(s.modeCeiling()).toBe('read_only')
  })
})

describe('signature', () => {
  const keys = generateKeyPairSync('ed25519')
  const pem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const signed = (dir: string, obj: unknown, tamper = false): void => {
    const f = put(dir, obj)
    const sig = sign(null, fs.readFileSync(f), keys.privateKey).toString('base64')
    fs.writeFileSync(`${f}.sig`, sig)
    fs.writeFileSync(path.join(dir, 'managed-policy.pub'), pem)
    if (tamper) fs.writeFileSync(f, JSON.stringify({ version: 1, mode: { ceiling: 'skip_confirmations' } }))
  }
  it('a correctly signed file is used and marked signed', () => {
    const dir = tmp()
    signed(dir, { version: 1, mode: { ceiling: 'read_only' } })
    const s = open(dir)
    expect(s.snapshot()).toMatchObject({ state: 'ok', signed: true })
    expect(s.modeCeiling()).toBe('read_only')
  })
  it('a file changed after signing is not used, and the agent is off', () => {
    const dir = tmp()
    signed(dir, { version: 1, mode: { ceiling: 'read_only' } }, true)
    const s = open(dir)
    expect(s.snapshot()).toMatchObject({ state: 'untrusted', reason: 'bad_signature', failClosed: true })
    expect(s.agentAllowed()).toBe(false)
    expect(s.modeCeiling()).toBeUndefined()
  })
  it('with a key deployed, a file with no signature is not used either', () => {
    const dir = tmp()
    put(dir, { version: 1 })
    fs.writeFileSync(path.join(dir, 'managed-policy.pub'), pem)
    expect(open(dir).snapshot()).toMatchObject({ reason: 'missing_signature', failClosed: true })
  })
  it('a signature by another key is refused', () => {
    const dir = tmp()
    const other = generateKeyPairSync('ed25519')
    const f = put(dir, { version: 1 })
    fs.writeFileSync(`${f}.sig`, sign(null, fs.readFileSync(f), other.privateKey).toString('base64'))
    fs.writeFileSync(path.join(dir, 'managed-policy.pub'), pem)
    expect(open(dir).snapshot().reason).toBe('bad_signature')
  })
})
