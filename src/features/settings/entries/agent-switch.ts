// SPDX-License-Identifier: AGPL-3.0-only
// 14.12 clarity (C5, B11): the agent's own on/off switch (Settings › Your AI, settings/AgentSwitchSection.tsx: its row is `agent-switch-row`) is a control that Settings' search finds
// and that the agent's "… › Settings" lands on, highlighted: one obvious way to turn the agent off. A new entries file, so registry.ts needs no edit.
// Only where the Your AI page exists (the window has the agent bridge: aciraSwitchAvailable, the test BrowserSettings' menu uses), so search never offers a row on a missing page.
// The section is AgentSwitchSection's AGENT_SETTINGS_LABEL, written out: this model file must not pull in that React view (see aciraAvailable.ts).
import { defineSettings } from '../model';
import { aciraSwitchAvailable } from '../aciraAvailable';
import { subscribeAgentEnabled } from '../agentSwitch';
import { t } from '../../../i18n';

const build = () => aciraSwitchAvailable()
  ? defineSettings('Your AI', [ // i18n-ignore: section key (AGENT_SETTINGS_LABEL)
      { id: 'agent-switch-row', title: t('agentSwitch.title'), description: t('aciraSettings.lede.agent'), aliases: ['agent', 'ai agent', 'turn off agent', 'turn on agent', 'agent off', 'agent on', 'disable agent', 'enable agent', 'your ai'] },
    ])
  : [];

// rebuilt in place like entries/acira.ts, so registry.ts (which listens after this module) follows the switch
const index = build();
subscribeAgentEnabled(() => void index.splice(0, index.length, ...build()));
export default index;
