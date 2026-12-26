import { defineSettings } from '../model';
import { agentModule } from '../agentUiState';
import { aciraSettingsAvailable } from '../aciraAvailable';
import { subscribeAgentEnabled } from '../agentSwitch';

/* 99 SETP-4: every Settings > Acira row and group is findable in the Settings search (the agent view draws the rows, the browser's search never knew them). Only where the agent runs
 * (an ordinary window); the index and its words are in features/acira-rows/settingsIndex.ts. Choosing a result opens the page and the agent view scrolls to `anchor`. */
const build = () => {
  // the rows come from a file the agent's interface loads with its messages (agentUi.ts): none while the agent is off, and the list is rebuilt when it is ready
  const entries = aciraSettingsAvailable() ? agentModule('settingsIndex')?.aciraIndexEntries() ?? [] : [];
  const pages = [...new Set(entries.map((entry) => entry.page))];
  return pages.flatMap((page) =>
    defineSettings(
      page,
      entries
        .filter((entry) => entry.page === page)
        .map((entry, index) => ({
          id: `acira-${page.toLowerCase().replace(/[^a-z0-9]+/g, '')}-${index}`,
          title: entry.title,
          description: entry.description,
          group: entry.group,
          aliases: entry.aliases,
          anchor: entry.anchor,
          when: 'regular-profile' as const,
        })),
    ),
  );
};

/* R101 UI-1: the index follows the agent switch (settings/agentSwitch.ts): switched off, none of Acira's rows are findable; switched on, they are again, without a reload. The array is rebuilt in
   place, and registry.ts (which listens after this module) rebuilds its own list from it. */
const index = build();
subscribeAgentEnabled(() => void index.splice(0, index.length, ...build()));
export default index;
