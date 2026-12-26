// SPDX-License-Identifier: AGPL-3.0-only
// VAULT3: magic links. The switch (Settings > Vault, "Open sign-in links from my mail", setting `mailLinks`) is OFF by default and independent of the mail-code switch: while it is off
// the tool does not exist for the model and the shell refuses too. A managed policy (an organisation that forces the switch) is asked through `configureManagedLinks`.

export const MAIL_LINKS_SETTING = 'mailLinks'

let enabledFn: () => boolean = () => false
let managedFn: (() => boolean | undefined) | undefined

/** Composition hook: `configureMailLinks(() => settings.get('mailLinks', false) === true)`. */
export function configureMailLinks(fn: () => boolean): void {
  enabledFn = fn
}

/** Composition hook for an organisation's forced value (`managedSetting('mailLinks')`): true/false overrides the person's choice, undefined leaves it. A failing read is OFF. */
export function configureManagedMailLinks(fn: (() => boolean | undefined) | undefined): void {
  managedFn = fn
}

/** The switch, read live (a flip takes effect on the next step). A failing read is OFF; a managed OFF beats the person's ON. */
export function mailLinksEnabled(): boolean {
  try {
    const forced = managedFn?.()
    if (forced === false) return false
    if (forced === true) return true
    return enabledFn() === true
  } catch {
    return false
  }
}
