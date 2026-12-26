import { DotMatrix, type MatrixPreset, type MatrixTone } from './DotMatrix';
import type { AgentLiveState } from '../ui/agentTabs';
import { LIGHTS } from '../ui/agentLights';
import '../styles/agent-presence.css';

/** 98 §C.8 / 99 CHR-1, the agent's lights on every chrome surface (the toolbar's Acira button, the tab icon slot in the strip and the sidebar, the address field's presence button):
 *  working = loader, checking (the isolated investigator looks at something) = scan, needs you = the accent heartbeat with the centre dot held lit between beats, you have the tab = still.
 *  ALWAYS visible: the unlit grid is always drawn (ink at --dm-unlit, .16 light / .20 dark), the lit dots are the surface's primary ink and, for needs you, the accent. Colour alone:
 *  never a plate, a chip or a ring behind them. */
export const AGENT_LIGHTS: Readonly<Record<AgentLiveState, { preset: MatrixPreset; tone: MatrixTone }>> = Object.freeze({
  working: { preset: 'loader', tone: 'ink' },
  checking: { preset: 'scan', tone: 'ink' },
  needs: { preset: 'needsYou', tone: 'accent' },
  control: { preset: 'still', tone: 'ink' },
});

/** 100 section 4: 14 px everywhere (the browser's own tab loader size), round dots, centred in the slot they sit in; a caller may ask for another size, none asks for more than the slot holds. */
export function AgentTabLights({ state, size, reducedMotion, className }: { state: AgentLiveState; size?: number; reducedMotion?: boolean; className?: string }) {
  const { preset, tone } = AGENT_LIGHTS[state];
  return <DotMatrix preset={preset} tone={tone} size={size ?? LIGHTS.size} lights reducedMotion={reducedMotion} className={`agent-lights ${className ?? ''}`.trim()}/>;
}
