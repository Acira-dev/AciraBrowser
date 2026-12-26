// SPDX-License-Identifier: AGPL-3.0-only
/* What the page needs before the agent may show anything, and whether it has it (the small half: it imports nothing of the agent, so any bundle that reads the agent switch can hold it).
 * The agent's messages (src/i18n/agent/keys.json: kept out of the browser's catalogs, one file per language) and its interface code (a few chunks of the page, agentUi.ts) are read when the
 * switch is on: at start before the first render (main.tsx), at a flip before any screen is told (agentSwitch.ts). Until they are in, `agentEnabledNow()` says "off": nothing of the agent is
 * drawn, and a person never sees a message id or English first. With the agent off none of it is read. */

/** The agent's interface code that the browser's own screens do not need while the agent is off, by name (agentUi.ts lists where each comes from). A screen asks for it through `agentModule(name)`:
 *  null until it is loaded, so what draws it is a component rendered only while the agent is on (never a hook the browser's screen calls every time: the number of hooks must not change at a flip). */
export interface AgentSlots {
  // filled in by agentUi.ts (the page's entry, by declaration merging): naming the modules here would put the browser's whole screen graph into the type check of every bundle that reads the switch (the panel's)
}
const loaded: Partial<AgentSlots> = {};
const declared = new Set<keyof AgentSlots>();
let loader: (() => Promise<void>) | null = null;
// The agent's messages (src/i18n): registered by the page's entry (main.tsx). A bundle or a test that registers none has nothing to wait for, and the agent reads as the bridge says.
let messages = { ready: () => true, ensure: (): Promise<void> => Promise.resolve() };
export function registerAgentMessages(ready: () => boolean, ensure: () => Promise<void>): void { messages = { ready, ensure }; }
let loading: Promise<boolean> | null = null;

/** agentUi.ts (the page's entry only) tells which slots exist and how to read them; a bundle without it (the agent's light, the panel) has none and needs only the messages. */
export function registerAgentUi(names: (keyof AgentSlots)[], load: () => Promise<void>): void { names.forEach((name) => declared.add(name)); loader = load; }
export function setAgentModule<K extends keyof AgentSlots>(name: K, module: AgentSlots[K]): void { loaded[name] = module; }

/** The agent's interface code `name`, once it is loaded (agentUiReady); null before. */
export const agentModule = <K extends keyof AgentSlots>(name: K): AgentSlots[K] | null => (loaded[name] as AgentSlots[K] | undefined) ?? null;

/** Everything the agent's screens need is loaded. */
export const agentUiReady = (): boolean => messages.ready() && [...declared].every((name) => loaded[name] !== undefined);

/** Loads it (once). Resolves true when it is ready, false when a file could not be read (the agent then stays hidden; the next state push tries again). Never throws. */
export function loadAgentUi(): Promise<boolean> {
  if (agentUiReady()) return Promise.resolve(true);
  loading ??= Promise.all([messages.ensure(), loader?.()]).then(() => true, () => false).finally(() => { loading = null; });
  return loading;
}
