// SPDX-License-Identifier: AGPL-3.0-only
// SEC-R110: who a Windows process really is. A pid is only a number the system hands out again; "this is the program Acira started" is the pid AND the time the process was created.
// Two small PowerShell scripts, built from integers and plain file-name characters only (nothing a program wrote is ever put into a script, names are checked against isSafeName first):
//   - processFacts: the creation time (epoch milliseconds), the parent's pid and the image name of each pid that is alive now;
//   - endMatchingProcesses: for each (pid, creation time, parent, name) the process is looked up and, ONLY when all of them are the recorded ones, ended with its whole tree, in the same script
//     (a few milliseconds between the look and the kill, not the half second a second process start would leave). A pid that is gone, or that now belongs to another program, is left alone.
// Elsewhere than Windows nothing here runs (the POSIX kill takes the process group).
import { execFile } from 'node:child_process'
import { join } from 'node:path'

/** Runs a PowerShell script and returns what it wrote to stdout; undefined when it could not run at all (not found, timed out). Replaceable by a test. */
export type ScriptRunner = (script: string) => Promise<string | undefined>

const SCRIPT_TIMEOUT_MS = 15_000

export const powershellRunner: ScriptRunner = (script) =>
  new Promise((resolve) => {
    try {
      const root = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows'
      const exe = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      execFile(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true, timeout: SCRIPT_TIMEOUT_MS, maxBuffer: 1_000_000 }, (error, stdout) => {
        resolve(error && !stdout ? undefined : String(stdout ?? ''))
      })
    } catch {
      resolve(undefined)
    }
  })

const isPid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n < 0x7fffffff
const isMs = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0

/** The creation time of a process as the script reads it: epoch milliseconds, the same value for the same process every time. */
const CREATED_MS = '([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds()'

/** What a live process is, as the system reports it now. */
export interface ProcFacts {
  /** Creation time, epoch ms. */
  created: number
  /** The pid of the process that started it (the system keeps this number even after that process has ended). */
  ppid: number
  /** The image name (for example "node.exe"). */
  name: string
}

/** A program name as it can safely be put into a script and compared again: plain file-name characters only (anything else is never recorded, so never ended). */
export const isSafeName = (n: unknown): n is string => typeof n === 'string' && /^[A-Za-z0-9._ ()+-]{1,64}$/.test(n)

/**
 * What the system says about every one of `pids` that is alive now; a pid that is gone is missing from the answer. undefined: the script could not run, so nothing is known (a pid missing
 * from a defined answer IS gone).
 */
export async function processFacts(pids: readonly number[], run: ScriptRunner = powershellRunner, platform: NodeJS.Platform = process.platform): Promise<Map<number, ProcFacts> | undefined> {
  const out = new Map<number, ProcFacts>()
  const list = [...new Set(pids.filter(isPid))].slice(0, 64)
  if (platform !== 'win32') return undefined
  if (list.length === 0) return out
  const script = `$ErrorActionPreference='SilentlyContinue'; foreach ($id in @(${list.join(',')})) { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $id); if ($p) { '{0} {1} {2} {3}' -f $id, ${CREATED_MS}, $p.ParentProcessId, $p.Name } }`
  const text = await run(script)
  if (text === undefined) return undefined
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\d+) (\d+) (\d+) (.*?)\s*$/.exec(line.trim())
    if (m) out.set(Number(m[1]), { created: Number(m[2]), ppid: Number(m[3]), name: m[4]! })
  }
  return out
}

/** The creation time (epoch ms) of every one of `pids` that is alive now (see processFacts). */
export async function processCreationTimes(pids: readonly number[], run: ScriptRunner = powershellRunner, platform: NodeJS.Platform = process.platform): Promise<Map<number, number> | undefined> {
  const facts = await processFacts(pids, run, platform)
  return facts ? new Map([...facts].map(([pid, f]) => [pid, f.created])) : undefined
}

export type EndMatching = 'ended' | 'gone' | 'failed'

/**
 * Ends each process (with its whole tree) that is STILL the recorded one: same pid, same creation time and, when recorded, the same image name and parent. 'gone': no such process, or a
 * different program now has that pid (left alone). 'failed': it is the recorded process and the kill did not succeed, or the script could not run at all.
 * An item with an unsafe name or a malformed number is dropped before the script is built (it is not reported as ended or failed either); the tree kill never starts from an entry that fails a check.
 */
export async function endMatchingProcesses(
  items: ReadonlyArray<{ pid: number; created: number; ppid?: number; name?: string }>,
  run: ScriptRunner = powershellRunner,
  platform: NodeJS.Platform = process.platform,
): Promise<Map<number, EndMatching>> {
  const out = new Map<number, EndMatching>()
  const list = items.filter((i) => isPid(i.pid) && isMs(i.created) && (i.ppid === undefined || isPid(i.ppid)) && (i.name === undefined || isSafeName(i.name))).slice(0, 64)
  if (list.length === 0) return out
  if (platform !== 'win32') {
    for (const i of list) out.set(i.pid, 'failed')
    return out
  }
  // one flat list of integers (pid, creation time, parent pid or 0 = not checked; three numbers per process: a list of triples would collapse into one flat list when there is only one) and one list
  // of names ('' = not checked); the names were checked against isSafeName above, so none holds a quote
  const flat = list.map((i) => `${i.pid},${i.created},${i.ppid ?? 0}`).join(',')
  const names = list.map((i) => `'${i.name ?? ''}'`).join(',')
  const script =
    `$ErrorActionPreference='SilentlyContinue'; $a = @(${flat}); $n = @(${names}); for ($j = 0; $j -lt $n.Count; $j++) { $id = $a[3 * $j]; $ms = $a[3 * $j + 1]; $pp = $a[3 * $j + 2]; $nm = $n[$j]; ` +
    `$p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $id); ` +
    `if (-not $p -or ${CREATED_MS} -ne $ms -or ($pp -ne 0 -and $p.ParentProcessId -ne $pp) -or ($nm -ne '' -and $p.Name -ne $nm)) { '{0} gone' -f $id; continue }; ` +
    `& (Join-Path $env:SystemRoot 'System32\\taskkill.exe') /pid $id /T /F | Out-Null; if ($LASTEXITCODE -eq 0) { '{0} ended' -f $id } else { '{0} failed' -f $id } }`
  const text = (await run(script)) ?? ''
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\d+) (ended|gone|failed)\s*$/.exec(line.trim())
    if (m) out.set(Number(m[1]), m[2] as EndMatching)
  }
  for (const i of list) if (!out.has(i.pid)) out.set(i.pid, 'failed') // the script could not say: not "gone", so it is reported
  return out
}

/**
 * Asks for creation times one process at a time but runs ONE script for the ones asked within a few milliseconds of each other (an agent start reports its root and its first programs together).
 * Never throws. The answer is what the system says about the process now; 'gone' when the script ran and the process was not there any more (a short-lived helper); undefined when nothing could be learned.
 */
export function createIdentityBatcher(run: ScriptRunner = powershellRunner, platform: NodeJS.Platform = process.platform, delayMs = 40): (pid: number) => Promise<ProcFacts | 'gone' | undefined> {
  let waiting: Array<{ pid: number; resolve: (f: ProcFacts | 'gone' | undefined) => void }> = []
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = (): void => {
    timer = undefined
    const batch = waiting
    waiting = []
    void processFacts(batch.map((b) => b.pid), run, platform).then(
      (found) => { for (const b of batch) b.resolve(found ? (found.get(b.pid) ?? 'gone') : undefined) },
      () => { for (const b of batch) b.resolve(undefined) },
    )
  }
  return (pid) =>
    new Promise<ProcFacts | 'gone' | undefined>((resolve) => {
      if (platform !== 'win32' || !isPid(pid)) return resolve(undefined)
      waiting.push({ pid, resolve })
      if (!timer) {
        timer = setTimeout(flush, delayMs)
        timer.unref?.()
      }
    })
}
