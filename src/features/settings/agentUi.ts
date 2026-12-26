// SPDX-License-Identifier: AGPL-3.0-only
/* The page's entry for the agent's interface code (main.tsx imports this, nothing else does): which chunks of the page are the agent's own and read only when the switch is on.
 * agentUiState.ts holds what the rest of the page asks (agentModule, loadAgentUi, agentUiReady); this file is the one place that names the files, so a bundle that only reads the agent switch
 * does not take them along. */
import { registerAgentUi, setAgentModule, type AgentSlots } from './agentUiState';

declare module './agentUiState' {
  interface AgentSlots {
    /** the New Tab box's controls: model, posture, attachments, usage ring */
    composer: typeof import('../newtab/ComposerControls');
    /** the rows of Settings > Acira (their words and where they sit), for the Settings search */
    settingsIndex: typeof import('../acira-rows/settingsIndex');
  }
}

const SLOTS: { [K in keyof AgentSlots]: () => Promise<AgentSlots[K]> } = {
  composer: () => import('../newtab/ComposerControls'),
  settingsIndex: () => import('../acira-rows/settingsIndex'),
};
const names = Object.keys(SLOTS) as (keyof AgentSlots)[];
registerAgentUi(names, async () => { await Promise.all(names.map(async (name) => { setAgentModule(name, (await SLOTS[name]()) as never); })); });
