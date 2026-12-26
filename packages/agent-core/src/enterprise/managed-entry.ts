// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE control 2: where the managed policy lives on THIS machine, and the one shared instance. Built twice from this file: into agent-core.cjs (the agent), and into desktop/agent/managed-policy.cjs, which the shell
// (agent-switch.cjs, the vault hooks of other builders) can load without waking the agent. Both share ONE instance through a global symbol, so there is one file watcher, and it exists only while the agent is on.
//
// Where the file goes (docs/agent/ENTERPRISE_CONTROLS.md):  Windows  %ProgramData%\Acira\managed-policy.json  (or the path in HKLM\SOFTWARE\Policies\Acira  ManagedPolicyFile)
//                                                           (the folder is found from Windows' own record and the programs started by their full path: windows-machine.ts, never the environment)
//                                                           macOS    /Library/Application Support/Acira/managed-policy.json
//                                                           Linux    /etc/acira/managed-policy.json
// A test profile (ACIRA_BROWSER_TEST_DATA set) may point ACIRA_MANAGED_POLICY_DIR at its own folder; without a test profile the variable is ignored, so a person cannot redirect the policy.

import fs from 'node:fs'
import path from 'node:path'
import { createMachineFacts, createWeakCache, windowsWeakLocation } from './windows-machine'
import { createManagedPolicy, managedLocations, type ManagedLocations, type ManagedMemory, type ManagedPolicyService, type ManagedSettingName } from './managed-policy'

const KEY = Symbol.for('acira.managedPolicy')
const SEEN = Symbol.for('acira.managedPolicy.seen')
type Holder = typeof globalThis & { [KEY]?: ManagedPolicyService; [SEEN]?: Map<string, ManagedMemory> }
/** What this Acira has seen of a policy file, for as long as it runs: a policy that switches the agent off takes its own service with it, and the next one would know nothing of a deleted file. */
const memoryOf = (file: string): ManagedMemory => {
  const g = globalThis as Holder
  const all = (g[SEEN] ??= new Map())
  let m = all.get(file)
  if (!m) all.set(file, (m = {}))
  return m
}

/** Windows only: where things are (ProgramData, the company's own policy file in HKLM, the system folder), found from Windows' own record (windows-machine.ts). The questions are started
 *  early without waiting (warmManagedLocations); a read that needs the answer before it is there asks in the waiting way, so a late answer is never "no policy"; one answer per process, so one
 *  run names one file (what this Acira has seen of a policy is kept by its path). */
const machine = createMachineFacts({
  log: (m) => { try { console.warn(m) } catch { /* a log */ } },
  // a complete answer that comes later, without anybody waiting for it: a running service moves to the file it names
  onComplete: () => { try { const have = (globalThis as Holder)[KEY]; if (have) { const l = policyLocations(); if (have.snapshot().file !== l.file) have.moveTo(l, memoryOf(l.file)) } } catch { /* the next read moves it */ } },
})
/** Started by the shell (agent-switch.cjs) as soon as it can; does nothing on other systems. */
export const warmManagedLocations = (): void => machine.warm()
const registryFile = (): string | undefined => (process.platform === 'win32' ? machine.get().policyFile : undefined)
const programData = (): string | undefined => (process.platform === 'win32' ? machine.get().programData : undefined)

/** Windows only: whether an ordinary user could write to the policy folder or file. Does not wait: false until the answer is back, then the shared service looks once more. */
const windowsWeak = createWeakCache({
  check: (file) => windowsWeakLocation(file, { systemDir: machine.get().systemDirectory, log: (m) => { try { console.warn(m) } catch { /* a log */ } } }),
  stat: (file) => { try { const f = fs.statSync(file), d = fs.statSync(path.dirname(file)); return { file: [f.mtimeMs, f.ctimeMs, f.size], folder: [d.ctimeMs, d.birthtimeMs] } } catch { return undefined } },
  onUpdate: () => { try { (globalThis as Holder)[KEY]?.refresh() } catch { /* the next look */ } },
})

export function policyLocations(env: NodeJS.ProcessEnv = process.env): ManagedLocations {
  const testDir = env.ACIRA_BROWSER_TEST_DATA && env.ACIRA_MANAGED_POLICY_DIR ? env.ACIRA_MANAGED_POLICY_DIR : undefined
  if (testDir) return managedLocations({ testDir })
  const reg = registryFile()
  const pd = programData()
  return managedLocations({ ...(reg ? { registryFile: reg } : {}), ...(pd ? { programData: pd } : {}) })
}
/** The weak-place check for this platform: the Windows one on Windows (a test profile's own folder is never judged), the default (owner and mode) elsewhere. */
const weakFor = (locations: ManagedLocations): { weakLocation?: (file: string) => boolean } =>
  process.platform === 'win32' && !(process.env.ACIRA_BROWSER_TEST_DATA && process.env.ACIRA_MANAGED_POLICY_DIR) ? { weakLocation: windowsWeak } : {}

/** The process-wide service (created on first use, watching the file). Disposing it (the agent is switched off) lets the next call make a fresh one. */
export function sharedManaged(o: { log?: (m: string) => void; watch?: boolean } = {}): ManagedPolicyService {
  const g = globalThis as Holder
  const have = g[KEY]
  const locations = policyLocations()
  // Windows: a question that could not be answered at the start (reg.exe held up) is asked again later; when the answer then names another policy file the SAME service moves to it (what the running agent
  // holds is this object: it must hear the new policy, so it is never swapped for another one); what this Acira has seen of a policy is kept by its path
  if (have) { if (have.snapshot().file !== locations.file) have.moveTo(locations, memoryOf(locations.file)); return have }
  const svc = createManagedPolicy({ locations, memory: memoryOf(locations.file), ...weakFor(locations), watch: o.watch ?? true, ...(o.log ? { log: o.log } : {}) })
  // A task's start calls refresh() on the object it holds: that is the moment the answer matters. It must not start on a Windows folder the loaded modules have not confirmed (the confirmation is made
  // now if it has not been yet), and a question that could not be answered is asked again (without waiting). Nothing happens on other systems.
  const refresh = svc.refresh.bind(svc)
  svc.refresh = () => { if (process.platform === 'win32') { try { machine.settle() } catch { /* the read goes on */ } } return refresh() }
  const dispose = svc.dispose.bind(svc)
  svc.dispose = () => { if ((globalThis as Holder)[KEY] === svc) (globalThis as Holder)[KEY] = undefined; dispose() }
  g[KEY] = svc
  return svc
}

/** One read with no watcher: for callers that must not keep anything running (the agent is off). While the agent is on this is the shared instance. */
function peek<T>(f: (s: ManagedPolicyService) => T): T {
  const have = (globalThis as Holder)[KEY]
  const locations = policyLocations()
  if (have) { if (have.snapshot().file !== locations.file) have.moveTo(locations, memoryOf(locations.file)); return f(have) }
  const s = createManagedPolicy({ locations, memory: memoryOf(locations.file), ...weakFor(locations), watch: false })
  try { return f(s) } finally { s.dispose() }
}
/** While the answer is no, the file is looked at again (a watch can be lost), so a policy that is put back or allows the agent again never needs a restart. */
export const managedAgentAllowed = (): boolean => peek((s) => { if (!s.agentAllowed()) s.refresh(); return s.agentAllowed() })
export const managedStatus = (): ReturnType<ManagedPolicyService['snapshot']> => peek((s) => s.snapshot())
/** The hook other builders call: the value an organisation set for a setting, or undefined (the person's own choice applies). */
export const managedSetting = (name: ManagedSettingName): boolean | number | string | string[] | undefined => peek((s) => s.managedSetting(name))
export { createManagedPolicy, managedLocations }
