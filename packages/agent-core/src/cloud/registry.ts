// SPDX-License-Identifier: AGPL-3.0-only
// ACCT3 (founder, live build: "when I sign into the agentic part of the browser, it signs me into the whole browser"): the agent's sign-in belongs to the browser PROFILE it was made in.
// This file is the one place that knows it. A `ProfileClouds` holds one Cloud per profile (each with its own session, snapshot and plan) and hands out a `cloud` VIEW that answers for the profile
// that is asking, so everything in the composition that says `cloud.account.snapshot()` / `cloud.session` / `cloud.signOut()` gets that profile's answer and no other:
//   - an explicit profile scope (`runInProfile`): set around every IPC call of a panel (its profile) and around a task's start (its home profile);
//   - else the profile of the task whose context the code runs in (`currentTask()` -> the run's home profile, registered by the composition);
//   - else NOBODY: the signed-out answer. There is no "first profile" and no "active profile" fallback anywhere (a person's tasks and data never ride on a profile that did not ask).
// The server is untouched: the install (device) identity is the same for every profile; each profile's own account links it as before.
import { AsyncLocalStorage } from 'node:async_hooks'
import { currentTask } from '../guard/task-context'
import type { Cloud } from './index'

const scope = new AsyncLocalStorage<string>()
/** Runs `fn` (and everything it awaits) as the given browser profile. */
export const runInProfile = <T,>(profileId: string, fn: () => T): T => scope.run(profileId, fn)
/** The explicit profile of the running code, if any. */
export const scopedProfile = (): string | undefined => scope.getStore()

export interface ProfileCloudsOptions {
  /** Builds the Cloud of one profile (its own session store). Called once per profile, lazily. */
  make(profileId: string): Cloud
  /** The signed-out Cloud for code that runs for no profile at all: same configuration, a store that never keeps anything. */
  anonymous(): Cloud
  /** The home profile of a run (registered once the run exists); undefined for an unknown run. */
  profileOfRun?(runId: string): string | undefined
  /** A profile's Cloud was just built (the composition hooks its sign-out Stop and its device link here). */
  onCreate?(profileId: string, cloud: Cloud): void
}

export interface ProfileClouds {
  /** The view: every member answers for the asking profile (see the header). */
  readonly cloud: Cloud
  /** The profile the running code is for, or undefined (= signed out). */
  profileNow(): string | undefined
  /** One profile's Cloud (explicit; created on first use). An empty / invalid id is the signed-out Cloud. */
  forProfile(profileId: string | undefined): Cloud
  /** Profiles whose Cloud exists now. */
  profiles(): string[]
  /** A browser profile was removed: its Cloud is let go. */
  forget(profileId: string): void
  dispose(): void
}

export function createProfileClouds(o: ProfileCloudsOptions): ProfileClouds {
  const clouds = new Map<string, Cloud>()
  let anon: Cloud | null = null
  const anonymous = (): Cloud => (anon ??= o.anonymous())
  const profileNow = (): string | undefined => {
    const explicit = scope.getStore()
    if (explicit) return explicit
    const task = currentTask()
    return task && o.profileOfRun ? o.profileOfRun(task) : undefined
  }
  const forProfile = (profileId: string | undefined): Cloud => {
    if (typeof profileId !== 'string' || !profileId) return anonymous()
    let c = clouds.get(profileId)
    if (!c) {
      c = o.make(profileId)
      clouds.set(profileId, c)
      try { o.onCreate?.(profileId, c) } catch { /* a hook never blocks a sign-in */ }
    }
    return c
  }
  const resolve = (): Cloud => forProfile(profileNow())
  const cloud = new Proxy({} as Cloud, {
    get(_t, key) {
      const target = resolve() as unknown as Record<PropertyKey, unknown>
      const v = target[key]
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
    },
    has: (_t, key) => key in resolve(),
  })
  return {
    cloud,
    profileNow,
    forProfile,
    profiles: () => [...clouds.keys()],
    forget(profileId) { const c = clouds.get(profileId); clouds.delete(profileId); try { c?.dispose?.() } catch { /* already disposed */ } },
    dispose() { for (const c of clouds.values()) { try { c.dispose?.() } catch { /* already disposed */ } } clouds.clear() },
  }
}
