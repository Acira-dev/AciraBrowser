// SPDX-License-Identifier: AGPL-3.0-only
// Profile labels for one run. The model only ever sees labels ('A' = home, 'B', 'C' in order of first use); every
// StepEvent, approval, takeover bar and replay frame carries the full ProfileRef so the UI can badge the account.

import type { BrowserHost, ProfileId, ProfileInfo, ProfileRef } from '../contracts'
import type { Run } from './run'
import { maskEmail } from './util'

export class ProfileDirectory {
  private infos = new Map<ProfileId, ProfileInfo>()
  private lastRefresh = 0

  constructor(
    private readonly host: Pick<BrowserHost, 'listProfiles'>,
    /** E's label source (svc.refForProfile): one source for the model's labels and the badges. */
    private readonly labelSource?: (runId: string, profileId: ProfileId) => ProfileRef | undefined,
  ) {}

  async refresh(): Promise<void> {
    try {
      const list = await this.host.listProfiles()
      this.infos = new Map(list.map((p) => [p.profileId, p]))
    } finally {
      this.lastRefresh = Date.now()
    }
  }

  info(profileId: ProfileId): ProfileInfo | undefined {
    return this.infos.get(profileId)
  }

  isRestricted(profileId: ProfileId): boolean {
    return this.infos.get(profileId)?.restricted === true
  }

  /** Stable per-run ProfileRef for a profile id (loads the profile list once, again when an id is unknown). */
  async ref(run: Run, profileId: ProfileId): Promise<ProfileRef> {
    const cached = run.profiles.get(profileId)
    if (cached) return cached
    const given = this.labelSource?.(run.id, profileId)
    if (given) {
      run.profiles.set(profileId, given)
      return given
    }
    if (!this.infos.has(profileId) || this.lastRefresh === 0) {
      try {
        await this.refresh()
      } catch {
        // fall through with a generic ref
      }
    }
    const info = this.infos.get(profileId)
    const label = String.fromCharCode(65 + Math.min(run.profiles.size, 25))
    const ref: ProfileRef = {
      profileId,
      label,
      name: info?.name ?? 'Profile',
      ...(info?.color ? { color: info.color } : {}),
      ...(maskEmail(info?.email) ? { emailMasked: maskEmail(info?.email) } : {}),
      home: profileId === run.home.profileId,
    }
    run.profiles.set(profileId, ref)
    return ref
  }

  /** The home ref for a new run (label 'A'). */
  async homeRef(profileId: ProfileId): Promise<ProfileRef> {
    if (!this.infos.has(profileId) || this.lastRefresh === 0) {
      try {
        await this.refresh()
      } catch {
        // generic ref below
      }
    }
    const info = this.infos.get(profileId)
    return {
      profileId,
      label: 'A',
      name: info?.name ?? 'Profile',
      ...(info?.color ? { color: info.color } : {}),
      ...(maskEmail(info?.email) ? { emailMasked: maskEmail(info?.email) } : {}),
      home: true,
    }
  }
}
