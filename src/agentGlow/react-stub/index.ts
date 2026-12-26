/** Stands in for `react` in the glow window's bundle (scripts/build-agent-glow.mjs aliases `react` to this folder). The page paints its lights with DotMatrix's React-free
 * `mountMatrix`; only the component in the same module imports React, and a glow window must not ship a copy of React for that. Never called. */
export const useEffect = (): void => undefined;
export const useRef = <T>(initial: T) => ({ current: initial });
// ui/agentTabs.ts (pulled in through the lights) imports useState for its hooks; the glow window never renders them.
// features/settings/agentSwitch.ts (also pulled in through the lights) reads the agent switch with useSyncExternalStore; never rendered here either.
export const useSyncExternalStore = <T>(_subscribe: unknown, getSnapshot: () => T): T => getSnapshot();
export const useState = <T>(initial: T | (() => T)): [T, (next: T) => void] => [typeof initial === 'function' ? (initial as () => T)() : initial, () => undefined];
