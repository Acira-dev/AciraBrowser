import { agentEnabledNow } from './agentSwitch';

/** This window can show Acira's settings (an ordinary window with the agent; never a private or Tor window, where main refuses anyway).
 *  A module of its own so the settings model (entries/acira.ts, run by the node tests) never pulls in the React view and its stylesheet. */
export const aciraSettingsAvailable = (): boolean =>
  typeof window !== 'undefined' && typeof (window as Window & { aciraAgentic?: { settingsSlot?: unknown } }).aciraAgentic?.settingsSlot === 'function' && agentEnabledNow();
/** This window can show the "Acira's agent" row at all (it has the agent bridge), whether the switch is on or off: Settings > Acira is one row when off, and that row turns it on. */
export const aciraSwitchAvailable = (): boolean =>
  typeof window !== 'undefined' && typeof (window as Window & { aciraAgentic?: { agentSwitch?: unknown } }).aciraAgentic?.agentSwitch === 'function';
