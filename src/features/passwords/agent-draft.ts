import {agentApi} from '../settings/agentSwitch';
/** Existing nonexecuting composer transfer. Never attach a vault item, form or saved value. */
export type VaultChatDraft={version:1;request_id:string;tab_id:string;objective:string;display_intent:'saved_item_setup'};
type Result={request_id:string;state:'queued'|'transferred'|'dismissed'|'expired'};
type Bridge={openChat:(request:VaultChatDraft)=>Promise<Result>};
const bridge=()=>agentApi<Partial<Bridge>>(); /* R101 UI-1: undefined while the agent is switched off */
export const vaultChatAvailable=()=>typeof bridge()?.openChat==='function';
const objective='Help me review one-time use of a saved login or card. Do not fill or submit anything until I review the supported setup and approve it.';
export function vaultChatDraft(tabId:string):VaultChatDraft{return{version:1,request_id:crypto.randomUUID(),tab_id:tabId,objective,display_intent:'saved_item_setup'};}
export async function openVaultChatDraft(request:VaultChatDraft):Promise<Result>{
 if(!request||Object.keys(request).sort().join('|')!=='display_intent|objective|request_id|tab_id|version'||request.display_intent!=='saved_item_setup'||request.version!==1||request.objective!==objective||typeof request.tab_id!=='string'||!request.tab_id||request.tab_id.length>128||typeof request.request_id!=='string'||!request.request_id||request.request_id.length>128)throw Error('Invalid workspace draft');
 const api=bridge();if(!api?.openChat)throw Error('Workspace unavailable');
 const value=await api.openChat(request);
 if(value?.request_id!==request.request_id||!['queued','transferred','dismissed','expired'].includes(value.state))throw Error('Workspace reply unconfirmed');
 return{request_id:value.request_id,state:value.state};
}
