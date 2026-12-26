// SPDX-License-Identifier: AGPL-3.0-only
// 24 Dec 2026 (the team, before the public Beta 15): has THIS install registered with THIS guard server? The app registered at the first task of every run of the app, and the server allows a few
// registrations per network address: a school or an office behind one address used them up with ordinary restarts, and a NEW computer there could not start a task ("can't be reached"). Now the install
// registers once, and again only when the server says (verified) that it does not know this install.
//   what it holds   the install id (already written next to it, in the install key's file) and the server's address (origin only). Nothing about a person, an account or a profile.
//   three states    `registered` (the server answered the registration for this install id at this address), `pending` (the install key was MADE here and has never registered: a busy server's slow_down then
//                   is a real refusal, not "probably known already"), or nothing (no file, a damaged one, another install id, another server: an install from before this file existed, a restored or copied
//                   folder whose key differs, a reset): register again, quietly.
//   small and safe  written whole, through a temporary file and a rename, mode 0600; a read or a write that fails is "nothing" and never stops a task.
import * as nodeFs from 'node:fs'
import * as path from 'node:path'
import type { InstallKeyFs } from './install-key'

export const REGISTERED_FILE = 'guard-registered.json'
const VERSION = 1
const ID_RE = /^[A-Za-z0-9_-]{16,64}$/

export type RegisteredState = 'registered' | 'pending' | 'unknown'

export interface RegisteredMark {
  readonly file: string
  /** what this install's mark says for this server; any doubt is `unknown` */
  state(installId: string): RegisteredState
  /** the server answered this install's registration */
  remember(installId: string): void
  /** the install key was just made here: it has never registered */
  pending(installId: string): void
  /** the server said (verified) it does not know this install: it is `pending` again (registered at the next start; a busy server is then a real refusal) */
  forget(installId: string): void
}

/** the server's address as it is kept: its origin, lower case; '' when it cannot be read */
export function serverOf(endpoint: string | null | undefined): string {
  try { return new URL(String(endpoint ?? '')).origin.toLowerCase() } catch { return '' }
}

export function createRegisteredMark(deps: { dir: string; endpoint: string | null | undefined; fileSystem?: InstallKeyFs }): RegisteredMark {
  const fsx: InstallKeyFs = deps.fileSystem ?? (nodeFs as unknown as InstallKeyFs)
  const file = path.join(deps.dir, REGISTERED_FILE)
  const server = serverOf(deps.endpoint)
  const write = (installId: string, state: 'registered' | 'pending'): void => {
    if (!ID_RE.test(installId) || !server) return
    try {
      fsx.mkdirSync(deps.dir, { recursive: true })
      const tmp = `${file}.tmp`
      fsx.writeFileSync(tmp, JSON.stringify({ v: VERSION, install: installId, server, state }), { mode: 0o600 })
      fsx.renameSync(tmp, file)
    } catch { /* a mark that cannot be written: the next start registers again */ }
  }
  return {
    file,
    state(installId) {
      try {
        const j = JSON.parse(fsx.readFileSync(file, 'utf8')) as { v?: unknown; install?: unknown; server?: unknown; state?: unknown } | null
        if (!j || j.v !== VERSION || j.install !== installId || j.server !== server || !server) return 'unknown'
        return j.state === 'registered' ? 'registered' : j.state === 'pending' ? 'pending' : 'unknown'
      } catch { return 'unknown' }
    },
    remember: (installId) => write(installId, 'registered'),
    pending: (installId) => write(installId, 'pending'),
    forget(installId) { if (ID_RE.test(installId) && server) write(installId, 'pending'); else { try { fsx.rmSync(file, { force: true }) } catch { /* the next start registers again in any case */ } } },
  }
}
