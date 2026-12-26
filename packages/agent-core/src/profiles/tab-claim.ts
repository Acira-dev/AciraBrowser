// SPDX-License-Identifier: AGPL-3.0-only
// Registry of tabs this stream opened in a non-home profile, each tied to the grant that allowed it. A grant that is
// revoked, expires or whose run ends releases exactly these tabs (the host closes them and drops the lease); a worker
// bound to a grant cannot use a tab of any other profile.

import type { ProfileId, TabId } from '../contracts'

export interface ProfileTabClaim {
  tabId: TabId
  profileId: ProfileId
  runId: string
  workerId: string
  grantId: string
}

export class ProfileTabClaims {
  private readonly byTab = new Map<TabId, ProfileTabClaim>()

  add(claim: ProfileTabClaim): void {
    this.byTab.set(claim.tabId, { ...claim })
  }

  get(tabId: TabId): ProfileTabClaim | undefined {
    return this.byTab.get(tabId)
  }

  remove(tabId: TabId): ProfileTabClaim | undefined {
    const c = this.byTab.get(tabId)
    this.byTab.delete(tabId)
    return c
  }

  forGrant(grantId: string): ProfileTabClaim[] {
    return [...this.byTab.values()].filter(c => c.grantId === grantId)
  }

  forRun(runId: string): ProfileTabClaim[] {
    return [...this.byTab.values()].filter(c => c.runId === runId)
  }

  countForGrant(grantId: string): number {
    return this.forGrant(grantId).length
  }

  all(): ProfileTabClaim[] {
    return [...this.byTab.values()]
  }
}

/** A parallel worker holds exactly one (profile, grant); anything else is refused. */
export interface WorkerBinding {
  runId: string
  workerId: string
  profileId: ProfileId
  /** Undefined for the home profile (no grant needed). */
  grantId?: string
}
