// SPDX-License-Identifier: AGPL-3.0-only
/* What of the agent stays in a window when the agent is off: nothing. A chat page (acira://chat) is a page of the agent, and a tab group made for one of its chats carries its mark. With the
 * agent off neither may stay: not after the switch is turned off, not when a saved session brings one back, not when someone types the address. The chat itself is kept by the agent. The
 * tab of a chat closes; the group is taken apart and the pages the agent opened stay as ordinary tabs (they are the person's now). Pure: tabs, groups and the switch in, the actions out. */
import { useEffect, useRef } from 'react';

interface TabLike { id: string; url: string }
interface GroupLike { id: string; agent?: { chatId: string } }
export type ChatTabAction = { type: 'tab.close'; id: string } | { type: 'tab.navigate'; tabId: string; url: string } | { type: 'tab.group.remove'; id: string };

export const isChatTabAddress = (url: string | undefined): boolean => typeof url === 'string' && url.toLowerCase().startsWith('acira://chat');

/** What to do with the chat tabs while the agent is off: close them, except that a window never loses its last tab (that one becomes the New Tab page). Nothing while the agent is on. */
export function chatTabActionsWhenOff(tabs: readonly TabLike[], agentOn: boolean, groups: readonly GroupLike[] = []): ChatTabAction[] {
  if (agentOn) return [];
  const chats = tabs.filter((tab) => isChatTabAddress(tab.url));
  const keepsOne = chats.length === tabs.length;
  const tabActions = chats.map((tab, index): ChatTabAction => (keepsOne && index === 0 ? { type: 'tab.navigate', tabId: tab.id, url: 'acira://new' } : { type: 'tab.close', id: tab.id }));
  return [...tabActions, ...groups.filter((group) => group.agent).map((group): ChatTabAction => ({ type: 'tab.group.remove', id: group.id }))];
}

const SENT_AGAIN_MS = 1500;
const keyOf = (action: ChatTabAction): string => (action.type === 'tab.navigate' ? `tab.navigate:${action.tabId}` : `${action.type}:${action.id}`);

/** Each change of the tabs or the groups runs the effect again before the browser's answer to the first removal is in, so the same removal went out four times and the later ones failed in main
 *  ("id is outside the current tabGroups scope"). The list also flips back for a moment: the tab list drawn ahead of main (the close is drawn at once) is replaced by an older answer of main that still has
 *  the tab, so an action is wanted, not wanted and wanted again within a few milliseconds. An action goes out once and is not sent again for SENT_AGAIN_MS; if it is still wanted after that, main refused it
 *  and it goes out again. While the agent is on nothing is remembered (`agentOn`: the next switch off starts from nothing). `sent` remembers when each went out. */
export function onlyNewChatTabActions(actions: readonly ChatTabAction[], sent: Map<string, number>, now: number, agentOn = false): ChatTabAction[] {
  if (agentOn) { sent.clear(); return []; }
  for (const [key, at] of [...sent]) if (now - at >= SENT_AGAIN_MS) sent.delete(key);
  const out: ChatTabAction[] = [];
  for (const action of actions) {
    const key = keyOf(action);
    if (sent.has(key)) continue;
    sent.set(key, now);
    out.push(action);
  }
  return out;
}

/** The chrome's own switch follows: whenever the tabs or the switch change. */
export function useChatTabsLeaveWithAgent(tabs: readonly TabLike[], groups: readonly GroupLike[], agentOn: boolean, dispatch: (action: ChatTabAction) => unknown): void {
  const sent = useRef(new Map<string, number>());
  useEffect(() => { for (const action of onlyNewChatTabActions(chatTabActionsWhenOff(tabs, agentOn, groups), sent.current, Date.now(), agentOn)) dispatch(action); }, [tabs, groups, agentOn, dispatch]);
}
