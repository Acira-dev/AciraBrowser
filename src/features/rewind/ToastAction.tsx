import { useEffect, useRef } from 'react';
import type { BrowserAction,ToastAction as Action } from '../../runtime/types';
import { formatShortcut } from '../../ui/platform';
import { settingsTargetAction } from '../../ui/settingsView';
import './toast-action.css';
/** The keyboard path for an action, shown beside it: Ctrl+Shift+T reopens the last closed tab or group as a whole. */
const keyHint=(action:Action)=>action.command.type==='tab.restore.batch'?formatShortcut('Ctrl Shift T'):'';
/** The toast's one text action (bible §4 / §8b-5: "Tab closed · Undo"). Never takes focus on appear. */
export function ToastAction({action,dispatch,onDone,className}:{action?:Action;dispatch:(action:BrowserAction)=>unknown;onDone?:()=>void;/** the agent's notice key brings its own class (its own look; the browser's toast key stays as it is) */className?:string}){
 /* 15.1: the pointer or the keyboard on a screenshot's notice: main makes its editor ready, so it grows out of the small picture the moment Edit is pressed (desktop/shot-editor.cjs prepare) */
 const button=useRef<HTMLButtonElement>(null),command=action?.command,shot=command?.type==='shot.act'&&command.command==='edit'?command.id:'';
 useEffect(()=>{const card=shot&&button.current?.closest('.t-toast');if(!card)return;const near=()=>{void dispatch({type:'shot.act',id:shot,command:'near'});};card.addEventListener('pointerenter',near,{once:true});card.addEventListener('focusin',near,{once:true});return()=>{card.removeEventListener('pointerenter',near);card.removeEventListener('focusin',near);};},[shot]);
 if(!action)return null;const hint=keyHint(action);
 return <button ref={button} type="button" className={className?`toast-action ${className}`:"toast-action"} aria-keyshortcuts={hint?'Control+Shift+T':undefined} onClick={()=>{void dispatch(action.settings?settingsTargetAction(action.command,{setting:action.settings}):action.command);onDone?.();}}>{action.label}{hint&&<kbd aria-hidden>{hint}</kbd>}</button>;
}
/** The key cap shown beside a toast's action (shared with the transient Toast geometry). */
export const toastActionKey=keyHint;
/** Toasts with an action stay 8s, plain ones 4s (bible §4); a notice (the engine cannot do something) stays 12s and has a ×. 17 Dec: the notice of a task that waits for the person has no
 *  display time: it stays until the question is answered (ui/toastQueue.ts staysUntilAnswered). */
export const toastDuration=(toast:{action?:Action;tone?:string}|null|undefined)=>toast?.action?.command.type==='agent.chat.show'?Infinity:toast?.tone==='info'?12000:toast?.action?8000:4000;
/** Width for the native overlay toast: text plus room for the action and its key hint. */
export const toastActionWidth=(toast:{action?:Action}|null|undefined)=>toast?.action?28+toast.action.label.length*8+(keyHint(toast.action)?keyHint(toast.action).length*7+14:0):0;
