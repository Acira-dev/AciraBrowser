// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE control 2, Windows: what the machine says about itself, never what the person's environment says. The company policy lives in a folder under
// ProgramData and is found with `reg` and judged with `icacls`. Environment variables (ProgramData, SystemRoot, PATH) are set by the person's own account, so a user could
// point Acira at a folder of theirs or at a program of theirs (review review, X-2), also by setting them to the usual values on a computer where Windows or ProgramData is
// elsewhere. So NO variable decides anything here. This file finds those places from what only an administrator can change:
//   - the Windows system folder: the folder of ntdll.dll among the modules this process has loaded (process.report), when that list is not there C:\Windows\System32 if it exists
//   - ProgramData: HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\ProgramData, or <system drive>\ProgramData when that cannot be read
//   - the company's own choice of another policy file: HKLM\SOFTWARE\Policies\Acira\ManagedPolicyFile
//   - whether an ordinary user could write to the policy folder or file (X-3): the folder's and the file's access list, read with icacls /save (security identifiers, so the
//     language of Windows does not matter). The OWNER is not read: no program Acira may start (it starts no script host and no command prompt: tests/no-script-host.test.cjs)
//     prints it. A folder an ordinary user made gets full control for that user in its own access list, which is what is seen; one whose maker took their own entry out
//     again is not (the guide's "take over the owner" step closes that).
// NEVER BLOCK: the questions are started early without waiting (warm) and a caller that needs the answer before it is there asks in the old, waiting way: a late answer is
// never read as "no policy". The rights check is only a warning in Settings: it runs without waiting, answers "not weak" until it is back, then asks for one more look.
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface MachineSeams {
  platform?: NodeJS.Platform
  /** process.report.getReport(): only `sharedObjects` is read. */
  report?: () => { sharedObjects?: unknown }
  exists?: (file: string) => boolean
  /** fs.realpathSync.native: resolves the kernel's own link to the system folder (the variable SystemRoot is never read). */
  realpath?: (file: string) => string
  /** Runs a program by FULL path with these arguments and returns what it printed; throws when it fails (the waiting way). */
  run?: (file: string, args: string[]) => string
  /** The same without waiting. */
  runAsync?: (file: string, args: string[]) => Promise<string>
  readFile?: (file: string) => Buffer
  /** The Windows system folder as the facts already found it (so the rights check does not look again). */
  systemDir?: string
  now?: () => number
  tmpDir?: () => string
  log?: (message: string) => void
}

const WIN = path.win32
const STANDARD_SYSTEM = 'C:\\Windows\\System32'
const defaultReport = (): { sharedObjects?: unknown } => {
  const r = process.report as unknown as { excludeNetwork?: boolean; getReport(): { sharedObjects?: unknown } } | undefined
  if (!r) return {}
  const before = r.excludeNetwork
  try { r.excludeNetwork = true; return r.getReport() } finally { try { r.excludeNetwork = before } catch { /* leave it */ } }
}
const defaultRun = (file: string, args: string[]): string => execFileSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 20 })
const defaultRunAsync = (file: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) => { execFile(file, args, { encoding: 'utf8', windowsHide: true, timeout: 4000, maxBuffer: 1 << 20 }, (error, out) => (error ? reject(error) : resolve(String(out)))) })

/** Which of the three ways answered (for the log and the hand check): the kernel's own link, the loaded modules, or the usual place. */
export type SystemSource = 'kernel-link' | 'module-list' | 'usual-place'
const clock = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now())
/** The Windows system folder, the fast way (nothing waits): (1) the kernel's link \\?\GLOBALROOT\SystemRoot\System32 resolved, at once; only X:\...\System32 with ntdll.dll in it counts; (2) when
 *  that gives nothing, the folder of ntdll.dll among the modules this process has loaded (process.report, a waiting call: read right away only because there is no other answer); (3) C:\Windows\System32
 *  when it exists. No environment variable decides anything. The link is the weaker answer (a DOS device name can be defined for one's own logon session, also one called GLOBALROOT), so an answer
 *  from it is confirmed once, later, off the start, with the module list (createMachineFacts): when the two differ the list wins. `tried` has the time of each way used, in milliseconds. */
export function systemDirectoryFrom(s: MachineSeams = {}): { dir: string; source: SystemSource; tried: { source: SystemSource; ms: number }[] } | undefined {
  if ((s.platform ?? process.platform) !== 'win32') return undefined
  const exists = s.exists ?? fs.existsSync, tried: { source: SystemSource; ms: number }[] = []
  const t0 = clock()
  try {
    const real = (s.realpath ?? ((f: string) => fs.realpathSync.native(f)))('\\\\?\\GLOBALROOT\\SystemRoot\\System32').replace(/^\\\\\?\\/, '')
    tried.push({ source: 'kernel-link', ms: Math.round(clock() - t0) })
    if (/^[A-Za-z]:\\[^"<>|*?]*\\system32$/i.test(real) && !real.split('\\').includes('..') && exists(`${real}\\ntdll.dll`)) return { dir: real, source: 'kernel-link', tried }
  } catch { tried.push({ source: 'kernel-link', ms: Math.round(clock() - t0) }) }
  const t1 = clock()
  const fromReport = reportedSystemDirectory(s)
  tried.push({ source: 'module-list', ms: Math.round(clock() - t1) })
  if (fromReport) return { dir: fromReport, source: 'module-list', tried }
  return exists(`${STANDARD_SYSTEM}\\ntdll.dll`) ? { dir: STANDARD_SYSTEM, source: 'usual-place', tried } : undefined
}
/** The stronger answer: the folder of ntdll.dll among the loaded modules (what the loader really mapped; no device name of the person's own can move it). A waiting call: asked off the start. */
export const confirmedSystemDirectory = (s: MachineSeams = {}): string | undefined => ((s.platform ?? process.platform) === 'win32' ? reportedSystemDirectory(s) : undefined)
export const systemDirectory = (s: MachineSeams = {}): string | undefined => systemDirectoryFrom(s)?.dir
function reportedSystemDirectory(s: MachineSeams): string | undefined {
  try {
    const list = (s.report ?? defaultReport)().sharedObjects
    if (!Array.isArray(list)) return undefined
    for (const entry of list) {
      if (typeof entry !== 'string' || !WIN.isAbsolute(entry) || /^\\\\/.test(entry) || WIN.basename(entry).toLowerCase() !== 'ntdll.dll') continue
      const dir = WIN.dirname(entry)
      if (/^[A-Za-z]:\\/.test(dir) && WIN.basename(dir).toLowerCase() === 'system32' && !dir.includes('..')) return dir
    }
  } catch { /* no list */ }
  return undefined
}
const driveOf = (dir: string | undefined): string => (dir && /^[A-Za-z]:/.test(dir) ? dir.slice(0, 2) : 'C:')

/** A Windows program by its full path in the system folder (reg.exe, icacls.exe), or undefined when there is none. */
export function machineTool(name: string, s: MachineSeams = {}, sys: string | undefined = systemDirectory(s)): string | undefined {
  if (!sys || !/^[a-z0-9]+\.exe$/i.test(name)) return undefined
  const file = WIN.join(sys, name)
  return (s.exists ?? fs.existsSync)(file) ? file : undefined
}

// ---- where things are (asked once per process) -----------------------------------------------------------------------------------------------------------------
export interface MachineFacts {
  systemDirectory?: string
  /** Which way found it (an answer from the kernel link is confirmed later with the module list). */
  systemSource?: SystemSource
  /** ProgramData from Windows' own record, else <system drive>\ProgramData. Never the variable. */
  programData: string
  /** The company's own choice of another policy file (HKLM\SOFTWARE\Policies\Acira\ManagedPolicyFile), when set. */
  policyFile?: string
  /** Both questions were really answered ("not there" counts): only then is the answer kept for the process. */
  complete: boolean
}
const PROFILE_LIST = ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList', '/v', 'ProgramData']
const POLICY_VALUE = ['query', 'HKLM\\SOFTWARE\\Policies\\Acira', '/v', 'ManagedPolicyFile']
/** "The value is not there" (reg.exe ends with code 1: the key or value does not exist) is an answer; "I could not ask" (it could not start, ran out of its four seconds, ended some other way) is not. */
type Asked = { state: 'value'; out: string } | { state: 'none' } | { state: 'failed' }
const notThere = (e: unknown): boolean => { const x = e as { status?: unknown; code?: unknown; killed?: unknown; signal?: unknown } | null; return (x?.status === 1 || x?.code === 1) && !x?.killed && !x?.signal }
const failed: Asked = { state: 'failed' }
function programDataFrom(a: Asked, drive: string, log: (m: string) => void): string {
  const fallback = `${drive}\\ProgramData`
  if (a.state === 'failed') { log(`ProgramData: the record could not be asked, using ${fallback}`); return fallback }
  if (a.state === 'none') { log(`ProgramData: the record has no such value, using ${fallback}`); return fallback }
  const m = /ProgramData\s+REG_(?:EXPAND_)?SZ\s+(.+?)\r?$/m.exec(a.out)
  // only %SystemDrive% is expanded, and with the drive found from the system folder: the person's environment is never asked
  const value = m?.[1]?.trim().replace(/%SystemDrive%/gi, drive)
  if (value && /^[A-Za-z]:\\[^%"<>|*?]+$/.test(value) && !value.split('\\').includes('..')) return WIN.normalize(value)
  log(`ProgramData: the record said ${m ? 'something unusable' : 'nothing'}, using ${fallback}`)
  return fallback
}
const policyFileFrom = (a: Asked): string | undefined => (a.state === 'value' ? /ManagedPolicyFile\s+REG_(?:EXPAND_)?SZ\s+(.+?)\r?$/m.exec(a.out)?.[1]?.trim() || undefined : undefined)
const optional = (policyFile: string | undefined): { policyFile?: string } => (policyFile ? { policyFile } : {})
/** The system folder for these questions: one given (`systemDir`: the modules said so, after the link was found wrong) or the fast way. */
const foundIn = (s: MachineSeams): ReturnType<typeof systemDirectoryFrom> => (s.systemDir ? { dir: s.systemDir, source: 'module-list', tried: [] } : systemDirectoryFrom(s))
function factsFrom(found: ReturnType<typeof systemDirectoryFrom>, reg: string | undefined, pd: Asked, pf: Asked, log: (m: string) => void): MachineFacts {
  const sys = found?.dir
  if (found) log(`Windows folder: ${found.dir} (from the ${found.source}; ${found.tried.map((t) => `${t.source} ${t.ms} ms`).join(', ')})`)
  if (!reg) log('no system folder found: the record cannot be asked')
  if (pf.state === 'failed') log('ManagedPolicyFile: could not be asked (it will be asked again)')
  return { ...(sys ? { systemDirectory: sys, systemSource: found.source } : {}), programData: programDataFrom(pd, driveOf(sys), log), ...optional(policyFileFrom(pf)), complete: !!reg && pd.state !== 'failed' && pf.state !== 'failed' }
}

/** The answers, asked in the waiting way (a caller that needs them now). */
export function machineFactsSync(s: MachineSeams = {}): MachineFacts {
  const log = s.log ?? (() => {}), found = foundIn(s), reg = machineTool('reg.exe', s, found?.dir), run = s.run ?? defaultRun
  const ask = (args: string[]): Asked => { if (!reg) return failed; try { return { state: 'value', out: run(reg, args) } } catch (e) { return notThere(e) ? { state: 'none' } : failed } }
  return factsFrom(found, reg, ask(PROFILE_LIST), ask(POLICY_VALUE), log)
}
/** The same without waiting: both questions go out together. */
export async function machineFactsAsync(s: MachineSeams = {}): Promise<MachineFacts> {
  const log = s.log ?? (() => {}), found = foundIn(s), reg = machineTool('reg.exe', s, found?.dir), run = s.runAsync ?? defaultRunAsync
  const ask = (args: string[]): Promise<Asked> => (reg ? run(reg, args).then((out): Asked => ({ state: 'value', out }), (e): Asked => (notThere(e) ? { state: 'none' } : failed)) : Promise.resolve(failed))
  const [pd, pf] = await Promise.all([ask(PROFILE_LIST), ask(POLICY_VALUE)])
  return factsFrom(found, reg, pd, pf, log)
}

/** One answer per process, kept only when BOTH questions were really answered ("not there" is an answer, "could not ask" is not: a busy start or a scanner holding reg.exe must not turn
 *  an organisation's own policy file into "no policy" for the whole run). `warm()` starts the questions without waiting (as early as the shell can); `get()` returns the complete answer when it is
 *  there and otherwise asks ONCE in the waiting way (a policy is never read as "not there" because the answer is late). When even that cannot be answered, the best known facts are used and the
 *  question is asked again at later calls WITHOUT waiting (a start must never hold the window for a slow computer), not more often than every half minute and at most three more times.
 *  CONFIRMATION (W-4): an answer whose Windows folder came from the kernel link is confirmed ONCE, `confirmAfterMs` (20 s) after it was first given, with the loaded modules (a waiting call, so not
 *  in front of the first window). Same folder: nothing happens. Different: the modules win, one log line, both questions are asked again with the right reg.exe without waiting, and `onComplete`
 *  says so (a service made with the false answers moves to the real file). `onComplete` is also called for a complete answer that comes late. */
export function createMachineFacts(s: MachineSeams & { onComplete?: (facts: MachineFacts) => void; confirmAfterMs?: number } = {}) {
  let answer: MachineFacts | undefined, best: MachineFacts | undefined, started = false, tries = 0, lastTry = -Infinity, asking = false, waitedOnce = false
  let override: string | undefined, confirmScheduled = false
  const now = s.now ?? Date.now, log = s.log ?? (() => {})
  const seams = (): MachineSeams => (override ? { ...s, systemDir: override } : s)
  const told = (facts: MachineFacts): void => { try { s.onComplete?.(facts) } catch { /* the next read moves it */ } }
  const confirmLater = (facts: MachineFacts): void => {
    if (confirmScheduled || facts.systemSource !== 'kernel-link' || (s.platform ?? process.platform) !== 'win32') return
    confirmScheduled = true
    const timer = setTimeout(confirm, s.confirmAfterMs ?? 20_000)
    timer.unref?.()
  }
  let confirmed = false
  /** The one decision: do the loaded modules agree with the folder the answer was built on? (a waiting call: off the start, or at a task's start). undefined = nothing to change. */
  const decide = (): string | undefined => {
    if (confirmed) return undefined
    confirmed = true
    const current = (answer ?? best)?.systemDirectory
    let real: string | undefined
    try { real = confirmedSystemDirectory(s) } catch { /* no list */ }
    if (!current || !real || real.toLowerCase() === current.toLowerCase()) { log(`Windows folder: confirmed by the loaded modules${real ? '' : ' (no list: the kernel link stands)'}`); return undefined }
    log(`Windows folder: the kernel link said ${current} but the loaded modules say ${real}: the modules win; the registry questions are asked again`)
    override = real
    return real
  }
  const adopt = (facts: MachineFacts): void => {
    if (facts.complete) { answer = facts; best = undefined } else { answer = undefined; best = facts }
    waitedOnce = true
    told(facts)
  }
  /** After the start, off the first window: confirmed without waiting for the registry (the list itself is a waiting call). */
  function confirm(): void {
    if (decide() === undefined) return
    machineFactsAsync(seams()).then(adopt, () => { /* the next get() asks again */ })
  }
  /** A task is about to start: it must not start on an answer the list has not confirmed. If the confirmation has not happened yet it happens NOW (waiting, once, at a task's start), and the
   *  questions it asks again are asked in the waiting way, so the task starts on the real answer. */
  function confirmNow(): void {
    if (!confirmScheduled || confirmed) return
    if (decide() === undefined) return
    adopt(machineFactsSync(seams()))
  }
  const keep = (facts: MachineFacts): void => { const late = best !== undefined; answer ??= facts; confirmLater(answer); if (late) told(answer) }
  const askAgain = (): void => {
    if (asking || tries >= 4 || now() - lastTry < 30_000) return
    asking = true; lastTry = now(); tries++
    machineFactsAsync(seams()).then((facts) => {
      asking = false
      if (facts.complete) keep(facts)
      else { log(`the machine's own record could not be asked completely (try ${tries}); using what is known${tries < 4 ? ', and asking again later' : ''}`); best ??= facts }
    }, () => { asking = false })
  }
  return {
    warm(): void {
      if (answer || started || (s.platform ?? process.platform) !== 'win32') return
      started = true
      machineFactsAsync(seams()).then((facts) => { if (facts.complete) keep(facts); else { best ??= facts; confirmLater(facts) } }, () => { /* get() asks again */ })
    },
    get(): MachineFacts {
      if (answer) return answer
      if (!waitedOnce) {
        // the first time anybody needs the answer before a complete one is there: asked in the waiting way, once
        waitedOnce = true; tries++; lastTry = now()
        const facts = machineFactsSync(seams())
        confirmLater(facts)
        if (facts.complete) return (answer = facts)
        log(`the machine's own record could not be asked completely (try ${tries}); using what is known, and asking again later`)
        best = facts
        return best
      }
      askAgain()
      return best ?? machineFactsSync(seams())
    },
    /** A task is about to start (the shell calls it through the service's refresh()): the confirmation is made now if it has not been yet, and a question that could not be answered is asked again
     *  (without waiting, not more often than every half minute). */
    settle(): void { confirmNow(); if (!answer) askAgain() },
    /** Whether a complete answer is already there (for tests and for the log). */
    get ready(): boolean { return answer !== undefined },
    /** Whether what get() gives is only the best known (a question could not be answered). */
    get partial(): boolean { return answer === undefined && best !== undefined },
  }
}

/** ProgramData from Windows' own record, else the folder on the system drive (the waiting way; kept for callers that ask once). */
export const machineProgramData = (s: MachineSeams = {}): string => machineFactsSync(s).programData

// ---- who may write -------------------------------------------------------------------------------------------------------------------------------------------
const TRUSTED_WORDS = new Set(['BA', 'SY', 'CO', 'OW', 'DA', 'EA', 'LA', 'S-1-5-18', 'S-1-5-32-544', 'S-1-3-0', 'S-1-3-4', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'])
// Domain Admins (-512), Enterprise Admins (-519) and the built-in Administrator (-500) of any domain or computer
const isTrusted = (trustee: string): boolean => TRUSTED_WORDS.has(trustee.toUpperCase()) || /^S-1-5-21-\d+-\d+-\d+-(500|512|519)$/i.test(trustee)
// SDDL's two-letter words for access rights, with their bits (a mask is written in letters when every bit has a name; for a folder CC..CR are the directory words)
const WORD_BITS: Record<string, number> = {
  CC: 0x1, DC: 0x2, LC: 0x4, SW: 0x8, RP: 0x10, WP: 0x20, DT: 0x40, LO: 0x80, CR: 0x100,
  SD: 0x10000, RC: 0x20000, WD: 0x40000, WO: 0x80000,
  GA: 0x10000000, GX: 0x20000000, GW: 0x40000000, GR: 0x80000000,
  FA: 0x1f01ff, FR: 0x120089, FW: 0x120116, FX: 0x1200a0,
}
// add file / write data, add subfolder / append, delete a child, delete, change the access list, change the owner, generic all, generic write
const WRITE_MASK = 0x2 | 0x4 | 0x40 | 0x10000 | 0x40000 | 0x80000 | 0x10000000 | 0x40000000

/** The access mask of an SDDL rights field: hex ("0x1200a9"), decimal, or letters ("DCLCRPCR", "FA"). undefined when it is none of these. */
export function rightsMask(rights: string): number | undefined {
  if (/^0x[0-9a-f]+$/i.test(rights)) return Number.parseInt(rights, 16)
  if (/^\d+$/.test(rights)) return Number.parseInt(rights, 10)
  if (rights.length % 2 !== 0 || !/^[A-Z]+$/.test(rights)) return undefined
  let mask = 0
  for (let i = 0; i < rights.length; i += 2) { const bits = WORD_BITS[rights.slice(i, i + 2)]; if (bits === undefined) return undefined; mask |= bits }
  return mask
}
/** Whether the access list holds a conditional entry (XA, XD, ZA: the right depends on a condition): it is neither counted nor passed over, the answer for that folder or file is "could not tell". */
export const hasConditionalEntry = (sddl: string): boolean => /D:/.test(sddl) && /\((XA|XD|ZA);/.test(sddl)
/** Whether an allow entry that applies to the object itself has rights this file cannot read (a word it does not know): neither counted nor passed over, the answer is "could not tell". */
export function hasUnreadableEntry(sddl: string): boolean {
  if (/D:[A-Z]*NO_ACCESS_CONTROL/.test(sddl)) return false
  const dacl = /D:[A-Z]*((?:\([^)]*\))*)/.exec(sddl)?.[1] ?? ''
  for (const ace of dacl.matchAll(/\(([^)]*)\)/g)) {
    const [type, flags = '', rights = '', , , trustee = ''] = (ace[1] ?? '').split(';')
    if (type === 'A' && !flags.includes('IO') && trustee && !isTrusted(trustee) && rightsMask(rights) === undefined) return true
  }
  return false
}
/** The trustees (other than administrators and the system) who could write, delete or change who may, from one SDDL access list. Inherit-only entries do not apply to the object itself;
 *  a deny never makes it weaker; no access list at all means everybody may do everything. A conditional allow (XA) is not counted here: hasConditionalEntry says it is there. */
export function writersIn(sddl: string): string[] {
  if (/D:[A-Z]*NO_ACCESS_CONTROL/.test(sddl)) return ['everyone (no access list)']
  const out: string[] = []
  const dacl = /D:[A-Z]*((?:\([^)]*\))*)/.exec(sddl)?.[1] ?? ''
  for (const ace of dacl.matchAll(/\(([^)]*)\)/g)) {
    const [type, flags = '', rights = '', , , trustee = ''] = (ace[1] ?? '').split(';')
    if (type !== 'A' || flags.includes('IO') || !trustee || isTrusted(trustee)) continue
    const mask = rightsMask(rights)
    if (mask !== undefined && (mask & WRITE_MASK) !== 0) out.push(trustee)
  }
  return out
}

/** icacls /save writes UTF-16 little endian, with or without a byte order mark (the sources disagree): a mark, or any zero byte, is UTF-16. */
export function decodeSaved(b: Buffer): string {
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le')
  // any zero byte at all: the folder's name may start with a non-Latin letter, where the first bytes carry none (UTF-8 text from icacls has no zero byte)
  if (b.includes(0)) return b.toString('utf16le')
  return b.toString('utf8')
}

/** Whether an ordinary user could write to the policy folder or file: true or false only when the reads say so clearly; undefined when they could not be done. Does not wait. */
export async function windowsWeakLocation(file: string, s: MachineSeams = {}): Promise<boolean | undefined> {
  const log = s.log ?? (() => {})
  if ((s.platform ?? process.platform) !== 'win32') return undefined
  const exists = s.exists ?? fs.existsSync
  if (!exists(file)) return false   // no policy file: nothing to protect, nothing run (a folder alone is looked at again at the next start)
  const icacls = machineTool('icacls.exe', s, s.systemDir ?? systemDirectory(s))
  if (!icacls) { log('Policy folder: no system folder found, rights not read'); return undefined }
  const run = s.runAsync ?? defaultRunAsync, read = s.readFile ?? ((f: string) => fs.readFileSync(f))
  let weak = false, clear = true, conditional = false, dir: string | undefined
  try {
    // a folder of our own with a random name, so nothing else can guess where the list is written
    dir = fs.mkdtempSync(path.join((s.tmpDir ?? os.tmpdir)(), 'acira-acl-'))
    for (const target of [WIN.dirname(file), file]) {
      const saved = path.join(dir, 'acl.txt')
      try {
        await run(icacls, [target, '/save', saved, '/c'])
        const text = decodeSaved(read(saved))
        if (!/D:/.test(text)) { clear = false; log(`Policy folder: the rights of ${target} could not be read`) }
        if (hasConditionalEntry(text)) { conditional = true; log(`Policy folder: ${target} has a conditional entry: not judged`) }
        if (hasUnreadableEntry(text)) { conditional = true; log(`Policy folder: ${target} has an entry with rights this program cannot read: not judged`) }
        const writers = writersIn(text)
        if (writers.length) { weak = true; log(`Policy folder: ${target} may be written by ${writers.join(', ')}`) }
      } catch { clear = false; log(`Policy folder: the rights of ${target} could not be read`) }
    }
  } catch { clear = false; log('Policy folder: the rights could not be read') }
  finally { if (dir) try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* a temp folder */ } }
  return weak ? true : clear && !conditional ? false : undefined
}

/** The weak-place answer without waiting: the last one (false until the first is back), and a new one is asked for, in the background, only when the file or its folder changed in a way a
 *  stat shows (modified, CHANGED time: changing rights moves ctime on NTFS; size; birth) or after `ttlMs` (5 minutes: a rights change that moves none of those is seen within minutes, never
 *  only after a restart). When an answer comes back different, `onUpdate` is called once (the caller looks again). `stat` returns undefined when there is no file: no cost, no warning. */
export function createWeakCache(o: { check: (file: string) => Promise<boolean | undefined>; stat: (file: string) => { file: number[]; folder: number[] } | undefined; now?: () => number; ttlMs?: number; onUpdate?: () => void }) {
  let last: { key: string; at: number; value: boolean } | undefined, asking: string | undefined
  return (file: string): boolean => {
    const facts = o.stat(file)
    if (!facts) { last = undefined; return false }
    const key = `${file}|${facts.file.join(':')}|${facts.folder.join(':')}`, t = (o.now ?? Date.now)()
    if (last && last.key === key && t - last.at < (o.ttlMs ?? 300_000)) return last.value
    if (asking === undefined) {
      asking = key
      o.check(file).then((v) => v, () => undefined).then((v) => {
        const before = last?.value ?? false
        // "could not tell" is no warning (windowsWeakLocation has put a line in the log); it also keeps what was known
        const value = v === undefined ? before : v
        last = { key, at: (o.now ?? Date.now)(), value }
        asking = undefined
        if (value !== before) { try { o.onUpdate?.() } catch { /* the caller's look */ } }
      })
    }
    return last?.value ?? false
  }
}
