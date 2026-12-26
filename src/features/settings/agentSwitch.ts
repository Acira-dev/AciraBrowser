// SPDX-License-Identifier: AGPL-3.0-only
/* R101 UI-1 (spec 105 G-12): the ONE answer to "does Acira's agent exist in this browser?" for the chrome.
 *
 * Main owns the setting (desktop/agent/agent-switch.cjs): "Just the browser" in first-run setup, and Settings > Acira > "Acira's agent", write it. It reaches
 * this window on the agent state the chrome already receives (`aciraAgentic.state().enabled`, pushed by desktop/agent/panel.cjs chromeState), so a flip in any
 * window shows up in every window at once, with no reload.
 *
 *   const on = useAgentEnabled();            // React: re-renders when the switch flips
 *   agentEnabledNow();                       // event handlers, module code
 *   const bridge = agentApi<MyBridge>();     // window.aciraAgentic, or undefined while the agent is OFF (or in a window that has none)
 *
 * Every chrome file that reads `window.aciraAgentic` reads it through `agentApi()`, so "agent off" is exactly what a private window already is: no bridge, no surface.
 * Nothing here talks to main except through the bridge. The switch and the browser's AI-free mode are two SEPARATE things that never touch each other: choosing the agent on or off
 * (`chooseAgent`) never reads or writes AI-free mode, and AI-free mode never hides the agent (founder, 21 Nov). */
import { useSyncExternalStore } from 'react';
import { agentUiReady, loadAgentUi } from './agentUiState';

/** The organisation's policy file is missing and that holds the agent off: until it is back or Acira restarts, or ('missing_strict') only until it is back. */
export type PolicyMissing = 'missing' | 'missing_strict';

interface RawBridge {
  state?: () => { enabled?: boolean; policyMissing?: PolicyMissing } | undefined;
  onState?: (listener: (state: { enabled?: boolean }) => void) => void | (() => void);
  agentSwitch?: (request: { enabled: boolean }) => Promise<SwitchAnswer>;
}
/** Main's answer to a write. `error` is a code, never text a person reads (the Settings row says `agentSwitch.failed` in the person's language when `ok` is false): 'unavailable' = this window has no agent bridge, 'failed' = no usable answer. */
export interface SwitchAnswer { ok: boolean; enabled?: boolean; error?: 'unavailable' | 'failed' | string }

const raw = (): RawBridge | undefined => (typeof window === 'undefined' ? undefined : (window as Window & { aciraAgentic?: RawBridge }).aciraAgentic);

/** This window has the agent bridge at all (an ordinary window of a build with the agent), whatever the switch says. */
export const agentBridgePresent = (): boolean => raw() !== undefined;

/** `window.aciraAgentic` whether or not the switch is on: ONLY for a subscription that must survive a flip (state pushes keep coming while the agent is off). Every read goes through agentApi(). */
export const rawAgentBridge = <T = unknown>(): T | undefined => raw() as unknown as T | undefined;

/** The bridge says the person turned the agent on (its words and screens may still be on their way: agentEnabledNow). */
export function agentSwitchedOn(): boolean {
  const bridge = raw();
  if (!bridge) return false;
  try {
    return bridge.state?.()?.enabled === true;
  } catch {
    return false;
  }
}

/** The agent exists in this window: the bridge is there, it says the person turned the agent on, and the agent's own messages are loaded (agentUi.ts), so its first screen is never drawn in ids or English. A bridge that cannot answer reads as off. */
export function agentEnabledNow(): boolean {
  return agentSwitchedOn() && agentUiReady();
}

/** `window.aciraAgentic` while the agent is on; undefined while it is off or absent. The one door every chrome reader uses. */
export function agentApi<T = unknown>(): T | undefined {
  return agentEnabledNow() ? (raw() as unknown as T) : undefined;
}

/** The one writer (main checks the sender): exactly `{enabled}` goes to main, nothing else. Never throws. */
export async function writeAgentSwitch(request: { enabled: boolean }): Promise<SwitchAnswer> {
  const write = raw()?.agentSwitch;
  if (!write) return { ok: false, error: 'unavailable' };
  try {
    const answer = await write({ enabled: request.enabled === true });
    // turned on: its words come in before anyone is told, so the first screen of the agent is complete
    // A file of the agent's that cannot be read (a missing or broken chunk): the agent could not draw one screen in words, so it is not left half on. The switch goes back off in main and the row says
    // "Acira could not change this. Try again." (agentSwitch.failed, a browser message): a plain sentence and a way forward, never an id.
    if (request.enabled === true && answer && typeof answer === 'object' && answer.ok && !(await loadAgentUi())) {
      try { await write({ enabled: false }); } catch { /* main keeps its own answer */ }
      return { ok: false, error: 'failed' };
    }
    return answer && typeof answer === 'object' ? answer : { ok: false, error: 'failed' };
  } catch {
    return { ok: false, error: 'failed' };
  }
}

/** "Just the browser" / "With the secure agent", from first-run setup's fork and from Settings > Acira: the agent switch and nothing else. */
export async function chooseAgent(on: boolean): Promise<{ ok: boolean; enabled: boolean; error?: string }> {
  const answer = await writeAgentSwitch({ enabled: on });
  return { ok: answer.ok, enabled: answer.ok ? on : agentEnabledNow(), ...(answer.error ? { error: answer.error } : {}) };
}

const listeners = new Set<() => void>();
let last: boolean | undefined;
let lastMissing: PolicyMissing | undefined;
let hooked = false;
function hook(): void {
  if (hooked) return;
  const bridge = raw();
  if (!bridge?.onState) return;
  hooked = true;
  last = agentEnabledNow();
  lastMissing = policyMissingNow();
  const check = () => {
    const next = agentEnabledNow(), missing = policyMissingNow();
    if (next === last && missing === lastMissing) return;
    last = next;
    lastMissing = missing;
    for (const listener of [...listeners]) listener();
  };
  try {
    bridge.onState(() => {
      // turned on from another window (or at start by the main process): the words load first, then every screen is told
      if (agentSwitchedOn() && !agentUiReady()) void loadAgentUi().then(check);
      check();
    });
  } catch {
    hooked = false;
  }
}

/** Why the agent is off although the person turned it on: the organisation's policy file is missing. undefined in every other case. */
const policyMissingNow = (): PolicyMissing | undefined => {
  try {
    return raw()?.state?.()?.policyMissing;
  } catch {
    return undefined;
  }
};

/** Calls `listener` whenever the switch flips or that reason comes or goes (not on every agent state push). Returns the unsubscribe. */
export function subscribeAgentEnabled(listener: () => void): () => void {
  hook();
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const usePolicyMissing = (): PolicyMissing | undefined => useSyncExternalStore(subscribeAgentEnabled, policyMissingNow, () => undefined);

export const useAgentEnabled = (): boolean => useSyncExternalStore(subscribeAgentEnabled, agentEnabledNow, () => false);
