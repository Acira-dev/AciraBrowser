// SPDX-License-Identifier: AGPL-3.0-only
/* Settings › Sidebar › Chats (the team, 22 Dec): the two rows of 14.11's Behaviour page that shape the sidebar, where people look for them, in 14.11's words: Show Chats in the sidebar and
 * Recent chats in the sidebar. The values are the agent's own (settings/behaviour.ts, pushed by main); the chrome cannot write them, so each row shows its value and one press opens
 * Your AI › Behaviour in this same frame, scrolled to that row (the anchor every Settings search hit for it uses). Only while the agent is on: off, it has no chats and no words loaded. */
import { useContext } from 'react';
import { t } from '../../i18n';
import { SettingAct, SettingGroup, SettingsNavContext } from './controls';
import { useAgentEnabled } from './agentSwitch';
import { useBehaviour } from './behaviour';
import { settingsRegistry } from './registry';
import { openSettings } from '../../ui/settingsView';
import type { SettingsPanelProps } from './panels';

export function AgentChatsRows({ state, dispatch }: SettingsPanelProps) {
  const on = useAgentEnabled(), go = useContext(SettingsNavContext);
  const shown = useBehaviour('behaviour.chatsInSidebar'), recent = useBehaviour('behaviour.recentChats');
  if (!on) return null;
  const open = (anchor: string) => {
    const hit = settingsRegistry.find((entry) => entry.anchor === anchor);
    if (hit) go(hit.id); else openSettings(state, dispatch, { section: 'Behavior' }); // i18n-ignore: section key (aciraSettings.behaviour)
  };
  return (
    <SettingGroup title={t('agent.chats.section')} id="sidebar-chats" foldValue={shown ? `${t('extensionmanager.on')}, ${recent}` : t('extensionmanager.off')}>
      <SettingAct id="sidebar-chats-shown" title={t('pn.behaviour.rows.showChatsInTheSidebar')} detail={t('pn.behaviour.rows.onlyOnceYouHaveA')} value={shown ? t('extensionmanager.on') : t('extensionmanager.off')} onPress={() => open('behaviour-row-behaviour.chatsInSidebar')} />
      {shown && <SettingAct id="sidebar-chats-recent" title={t('pn.behaviour.rows.recentChatsInTheSidebar')} detail={t('pn.behaviour.rows.chatsThatAreRunningOr')} value={String(recent)} onPress={() => open('behaviour-row-behaviour.recentChats')} />}
    </SettingGroup>
  );
}
