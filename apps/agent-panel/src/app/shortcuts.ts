import { tr } from '../ui/tr'
// SPDX-License-Identifier: AGPL-3.0-only
// The keyboard map (11-ux section 10) as data: the shortcuts sheet renders it and a test keeps it honest.
export interface Shortcut { keys: string; does: string; note?: string }
export interface ShortcutGroup { title: string; items: Shortcut[] }

export const isMac = (): boolean => typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || '')

/** `Mod` is Ctrl on Windows and Linux, Command on a Mac. */
export function shortcutGroups(mac: boolean = isMac()): ShortcutGroup[] {
  const mod = mac ? 'Cmd' : 'Ctrl'
  return [
    {
      title: tr("pn.shortcuts.writing"),
      items: [
        { keys: 'Enter', does: tr("pn.shortcuts.sendTheMessage"), note: tr("pn.shortcuts.whileAciraWorksItWaits") },
        { keys: 'Shift+Enter', does: tr("pn.shortcuts.newLine") },
        { keys: '@', does: tr("pn.chat.Composer.attachATab"), note: tr("pn.shortcuts.attachedTabsAreReadOnly") },
        { keys: '/', does: tr("pn.shortcuts.useASkillOrA") },
      ],
    },
    {
      title: tr("pn.shortcuts.stopping"),
      items: [
        { keys: 'Esc', does: tr("pn.shortcuts.closeTheOpenMenuList"), note: tr("pn.shortcuts.escNeverApprovesAnythingAnd") },
        { keys: 'Esc Esc' /* i18n-ignore: the keys */, does: tr("pn.shortcuts.stopTheCurrentTask"), note: tr('pn.shortcuts.escEscNote') },
        { keys: `${mod}+Shift+.`, does: tr("agent.presence.stopAll") },
      ],
    },
    {
      title: tr("pn.shortcuts.cardsAndApprovals"),
      items: [
        { keys: 'Tab', does: tr("pn.shortcuts.moveBetweenTheButtonsOf"), note: tr("pn.shortcuts.onAnApprovalAllowOnce") },
        { keys: 'Enter', does: tr("pn.shortcuts.pressTheFocusedButton") },
        { keys: 'Space', does: tr("pn.shortcuts.openTheEditorOfA") },
      ],
    },
    {
      title: tr("pn.app.panel"),
      items: [
        { keys: `${mod}+Shift+Y`, does: tr("pn.shortcuts.openOrCloseTheAcira"), note: tr("pn.shortcuts.worksFromTheBrowserThe") },
        { keys: `${mod}+Shift+Space`, does: tr("pn.shortcuts.askAciraFromAnyApp"), note: tr("pn.shortcuts.aSmallBoxThatStarts") },
        { keys: `${mod}+/ or ?`, does: tr("pn.shortcuts.showThisList") },
      ],
    },
  ]
}
