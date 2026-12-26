import {useEffect,useState,type ReactNode} from 'react';
import {AGENT_LIGHTS} from '../../components/AgentTabLights';
import {DotMatrix,type MatrixPreset,type MatrixTone} from '../../components/DotMatrix';
import {LIGHTS,mostUrgentState,needsCount} from '../../ui/agentLights';
import '../../styles/agent-presence.css';
import {t} from '../../i18n';
import {liveTotalOf,useAgentTabs} from '../../ui/agentTabs';
import {useBehaviour} from '../settings/behaviour';
import {agentApi,useAgentEnabled} from '../settings/agentSwitch';
import {installAgentSidePane} from './agentSidePane';
import { systemReducedMotion } from '../../ui/sharedMotion';
type Bridge={openChat:(request:{version:1;request_id:string;tab_id:string;objective:string})=>Promise<{request_id:string;state:'queued'|'transferred'|'dismissed'|'expired'}>};
function bridge(){return agentApi<Partial<Bridge>>();} /* R101 UI-1: undefined while the agent is switched off (settings/agentSwitch.ts) */
/* Three read-only starter tasks (no sign-in, nothing to approve). Same tasks as the panel's built-in starters
   (apps/agent-panel/src/app/onboarding/starters.ts); a click fills the box, Enter starts it. */
/* (getters: the agent's words are loaded when the agent is turned on, long after this module is read) */export const NEW_TAB_STARTERS=[{get label(){return t('setup.starter.headphones');},get prompt(){return t('pn.onboarding.starters.findThe3BestReviewed');}},{get label(){return t('setup.starter.news');},get prompt(){return t('pn.onboarding.starters.summarizeTheTop5Stories');}},{get label(){return t('setup.starter.rainy');},get prompt(){return t('pn.onboarding.starters.lookUpWhatToDo');}}];
export function agentComposerAvailable(){return typeof bridge()?.openChat==='function';}

/* The agent's live state from main (aciraAgentic.state()/onState): running and waiting counts for the toolbar button, panelInset, the pixels the docked
   agent panel covers on the right of the window (0 while it is closed), `side` (98 §A: the side panel is shown for THIS window's active tab, the toolbar
   button's pressed state) and `liveTotal` (runs and waits in every window of the browser, for "Stop all tasks"). */
type AgentState={running:number;awaiting:number;panelInset:number;side:boolean;liveTotal:number;/** DI-3: main found no model and no ready coding agent (the box shows "Connect AI" in Ask/Agent) */noModel?:boolean;/** premium pass: main bumps this when what is connected changes (the browser's sentences read the AI's name again) */aiRev?:number};
type StateBridge={onState?:(listener:(state:Partial<AgentState>)=>void)=>(void|(()=>void));state?:()=>Partial<AgentState>|undefined};
const IDLE:AgentState={running:0,awaiting:0,panelInset:0,side:false,liveTotal:0};
const stateBridge=()=>agentApi<StateBridge>();
/* Main's state, checked again at the edge (counts are non-negative whole numbers, the inset is bounded). */
const readState=(next?:Partial<AgentState>):AgentState=>({running:Math.max(0,Number(next?.running)||0),awaiting:Math.max(0,Number(next?.awaiting)||0),panelInset:Math.max(0,Math.min(1200,Math.round(Number(next?.panelInset)||0))),side:next?.side===true,liveTotal:liveTotalOf(next),noModel:typeof next?.noModel==='boolean'?next.noModel:undefined,aiRev:Math.max(0,Math.floor(Number(next?.aiRev)||0))});
const sameState=(a:AgentState,b:AgentState)=>a.running===b.running&&a.awaiting===b.awaiting&&a.panelInset===b.panelInset&&a.side===b.side&&a.liveTotal===b.liveTotal&&a.noModel===b.noModel&&a.aiRev===b.aiRev;
/* R101 UI-10: the page card beside the side panel follows main's state from the chrome's first frame (installed once; a no-op without the agent bridge) */
installAgentSidePane();
export function useAgentState():AgentState{
 /* seeded from the bridge on the first render: a button that mounts while a task runs does not flash idle */
 const [state,setState]=useState<AgentState>(()=>{try{const first=stateBridge()?.state?.();return first?readState(first):IDLE;}catch{return IDLE;}});
 const enabled=useAgentEnabled();
 useEffect(()=>{const api=stateBridge();if(!api){setState(old=>sameState(old,IDLE)?old:IDLE);return;}const apply=(next?:Partial<AgentState>)=>setState(old=>{const value=readState(next);return sameState(old,value)?old:value;});try{apply(api.state?.());}catch{/* no initial state */}let off:void|(()=>void);try{off=api.onState?.(apply);}catch{/* bridge without onState */}return()=>{if(typeof off==='function')off();};},[enabled]);
 return state;
}
/* Pixels of the New Tab page the agent panel covers: its centred content narrows by this much so nothing sits under the panel
   (the page eases there over 160 ms instead of jumping; reduced motion snaps). */
export function useAgentPanelInset():number{return useAgentState().panelInset;}
/* The toolbar button's name and tooltip (98 §A): "Acira", or "Acira · 2 tasks running" / "Acira · 1 task needs you" while there is something to say. */
export function agentToolbarLabel(state:Pick<AgentState,'running'|'awaiting'>):string{return state.awaiting>0?t('agent.toolbar.needs',{count:state.awaiting}):state.running>0?t('agent.toolbar.running',{count:state.running}):t('agent.toolbar.label');}/* R101 QA (N1): at rest the name and tooltip say what the button says, "Agent" */
export function AgentToolbarBadge(){
 /* 98 §C.8 / 99 CHR-1: the toolbar's Acira button says the state with its own lights and nothing else, in colour alone (no plate, no chip, no ring in any state): idle = the Acira mark (round 101, H4: a still 5x5 glyph, four lit dots in a diamond); working = the loader,
    checking = the scan, you have the tab = still, needs you = the accent heartbeat, all on the matrix whose unlit dots are always drawn; done = a check for 4 s. The most urgent state across the window's chats wins.
    The tooltip (agentToolbarLabel) names the count and a live region says it; with two or more waiting, their number sits at the top right in the accent, as text only. */
 const state=useAgentState(),tabs=useAgentTabs(),shown=useBehaviour('behaviour.showToolbarButton');
 const lit=mostUrgentState(state,tabs),waiting=needsCount(state,tabs);
 const label=state.awaiting>0||state.running>0?agentToolbarLabel(state):'';
 const reduced=systemReducedMotion();
 // ONE object in every state (spec 105 §2.16): the same canvas changes its pattern and cross-fades dot by dot (DotMatrix FADE .45 s), so the button never swaps one picture for another.
 // 22 Dec 2026 (the co-founder's notes, decided): the browser shows the agent's state with its classic 5 x 5 dot matrix again (the round 7 x 7 sign is retired)
 const look:{preset:MatrixPreset;tone:MatrixTone}=lit==='done'?{preset:'check',tone:'ink'}:lit?AGENT_LIGHTS[lit]:{preset:'mark',tone:'ink'};
 const glyph=<DotMatrix preset={look.preset} tone={look.tone} size={LIGHTS.size} lights reducedMotion={reduced} className="agent-lights agent-mark"/>;
 // Round 101 (N1): a quiet labelled button like the browser's own toolbar text buttons: the matrix glyph and the word "Agent" (the word drops away in a narrow toolbar, agent-presence.css). The label keeps the button's own ink;
 // only the glyph takes the lights' ink or the accent.
 return <span className="acira-agent-badge" data-state={lit==='needs'?'needs':lit==='done'?'done':lit?(lit==='control'?'control':'running'):undefined} data-lights={lit||undefined} data-hidden={shown?undefined:'true'}><span className="acira-agent-glyph-box" style={{color:lit?'var(--ed-ink, var(--text-primary))':undefined}}>{glyph}</span><span className="acira-agent-label" aria-hidden="true">{t('agent.toolbar.label')}</span>{lit==='needs'&&waiting>=1?<span className="acira-agent-badge-count" aria-hidden="true">{Math.min(waiting,9)}</span>:null}{label?<span role="status" style={{position:'absolute',width:1,height:1,overflow:'hidden',clip:'rect(0 0 0 0)',whiteSpace:'nowrap'}}>{label}</span>:null}</span>;
}
