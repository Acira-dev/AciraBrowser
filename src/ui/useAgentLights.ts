import { useMemo } from 'react';
import { chatTabKey, useAgentTabs, type AgentTabState, type AgentTabs } from './agentTabs';
import { isChatPage, withAcirTabs } from './agentLights';

/** The tab map for the strip and the sidebar rows: main's (the tabs a run acts on), plus each Acira chat tab under its own id with the state of ITS OWN chat's run (main names it under `chat:<tabId>`: UX pass FA, U2-16). */
export function useAgentTabsWithAcira(browserTabs: ReadonlyArray<{ id: string; url?: string }>): AgentTabs {
  const tabs = useAgentTabs();
  const ids = useMemo(() => browserTabs.filter(tab => isChatPage(tab.url)).map(tab => tab.id), [browserTabs]);
  return useMemo(() => withAcirTabs(tabs, ids), [tabs, ids]);
}

/** One tab's lights state (a sidebar row): main's state for it. An Acira (chat) page shows the state of its own chat's run, so a finished chat shows the idle mark (UX pass FA, U2-16). */
export function useAgentTabState(tabId: string, _url?: string): AgentTabState | undefined {
  const tabs = useAgentTabs();
  return (tabs[tabId] ?? tabs[chatTabKey(tabId)])?.state;
}
