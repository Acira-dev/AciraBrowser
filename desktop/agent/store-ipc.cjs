'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// IPC channels that only need the store, the host or the providers API (no run in progress): providers.*, settings.*, chats.*, tabs.list,
// replay.get, recordings.*. The runtime answers the rest (send, stop, approvals, takeover...). When the core offers a full composition
// (createAgentApp) it answers everything and none of this is used.
const {createProvidersApi}=require('./providers-ipc.cjs');

const fail=(message,code)=>Object.assign(new Error(message),{code});
const str=(value,max=200)=>typeof value==='string'?value.slice(0,max):'';

/** createStoreHandlers({store, host, core, secretBox, env, log, runtime: () => AgentRuntime | null}) -> {providersApi, handlers} */
function createStoreHandlers({store,host,core,secretBox,env,log,cloudAuth=null,runtime=()=>null}){
 const providersApi=createProvidersApi({store,secretBox,core,env,log,cloudAuth});
 const chats=store.repo('chats'),messages=store.repo('messages'),runs=store.repo('runs');
 const allSettings=()=>Object.fromEntries(store.repo('settings').list().map(row=>[row.id,row.value]));

 const handlers={
  'providers.list':()=>providersApi.list(),
  'providers.save':p=>providersApi.save(p),
  'providers.remove':p=>providersApi.remove(p),
  'providers.test':p=>providersApi.test(p),
  'providers.models':p=>providersApi.models(p),
  'providers.detectLocal':()=>providersApi.detectLocal(),

  'settings.get':p=>{const key=p&&typeof p==='object'?p.key:undefined;return typeof key==='string'&&key?store.settings.get(key,null):allSettings();},
  'settings.set':p=>{
   const key=p&&typeof p==='object'?p.key:undefined;
   if(typeof key!=='string'||!/^[A-Za-z0-9_.-]{1,80}$/.test(key))throw fail('Invalid setting.','invalid_args');
   if(JSON.stringify(p.value??null).length>20000)throw fail('That setting is too large.','invalid_args');
   store.settings.set(key,p.value??null);return{ok:true};
  },

  'tabs.list':async()=>(await host.listTabs()).map(tab=>({...tab,active:tab.visible})),

  'chats.list':()=>chats.list({$orderBy:'createdAt',$desc:true}),
  'chats.get':p=>{
   const chatId=str(p&&p.chatId);const chat=chatId?chats.get(chatId):undefined;
   if(!chat)return null;
   const chatRuns=runs.list({chatId});
   const events=chatRuns.flatMap(run=>store.events(run.id));
   const rt=runtime();
   const live=rt&&typeof rt.listRuns==='function'?rt.listRuns().find(r=>r.chatId===chatId&&!['done','stopped','error','interrupted','idle'].includes(r.state)):undefined;
   const out={chat,messages:messages.list({chatId,$orderBy:'createdAt'}),events,...(live?{activeRunId:live.runId}:{})};
   if(p&&p.withBuffer&&live&&typeof rt.attach==='function'){const buffered=[];try{rt.attach(chatId,0,e=>buffered.push(e))();}catch{/* no buffer */}out.buffered=buffered;}
   return out;
  },
  'chats.rename':p=>{const chat=chats.get(str(p&&p.chatId));if(!chat)throw fail('Chat not found.','not_found');chats.put({...chat,title:str(p.title,120).trim()||chat.title});return{ok:true};},
  'chats.delete':p=>{
   const chatId=str(p&&p.chatId);if(!chatId)throw fail('Chat not found.','not_found');
   const rt=runtime();if(rt&&typeof rt.deleteChat==='function')rt.deleteChat(chatId);
   store.transaction(()=>{for(const run of runs.list({chatId}))store.deleteRun(run.id);for(const m of messages.list({chatId}))messages.delete(m.id);chats.delete(chatId);});
   return{ok:true};
  },

  'replay.get':p=>{
   if(!core||typeof core.buildReplay!=='function')throw fail('Replay is not available in this build yet.','not_implemented');
   const runId=str(p&&p.runId,80);if(!runId)throw fail('Choose a run.','invalid_args');
   return core.buildReplay(store,runId);
  },

 };
 return{providersApi,handlers};
}

module.exports={createStoreHandlers};
