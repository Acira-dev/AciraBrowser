'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// providers.* IPC and the provider lookup the runtime uses. API keys: the panel sends a key to providers.save once; main encrypts it with
// SecretBox (safeStorage) and stores only the cipher in the `providers` table. The renderer only ever gets {id, kind, model, hasKey, keyLast4}.
// Errors thrown here carry fixed messages: a key never appears in an error, a log line or a result.
const crypto=require('node:crypto');

const KINDS=['anthropic','openai','google','openrouter','ollama','lmstudio','openai-compatible'];
const LOCAL_KINDS=new Set(['ollama','lmstudio']);
// Opt-in development keys, read by explicit name (a computed environment lookup is not allowed in shipped code: tests/test-hooks-packaged.test.cjs).
const envKey=(env,kind)=>kind==='google'?(env.GEMINI_API_KEY||env.GOOGLE_GENERATIVE_AI_API_KEY):kind==='anthropic'?env.ANTHROPIC_API_KEY:kind==='openai'?env.OPENAI_API_KEY:kind==='openrouter'?env.OPENROUTER_API_KEY:undefined;
const ENV_KINDS=['google','anthropic','openai','openrouter'];

const fail=(message,code)=>Object.assign(new Error(message),{code});
const text=(value,max)=>typeof value==='string'?value.trim().slice(0,max):'';

function validBaseUrl(value){
 const raw=text(value,300);
 if(!raw)return undefined;
 let url;try{url=new URL(raw);}catch{throw fail('That address is not valid.','invalid_args');}
 if(url.protocol!=='http:'&&url.protocol!=='https:')throw fail('The address must start with http:// or https://.','invalid_args');
 if(url.username||url.password)throw fail('Do not put a key or password in the address.','invalid_args');
 return url.href.replace(/\/$/,'');
}

function isLocalRow(row){
 if(LOCAL_KINDS.has(row.kind))return true;
 try{const host=new URL(row.baseUrl||'').hostname;return host==='localhost'||host==='127.0.0.1'||host==='[::1]';}catch{return false;}
}

/** createProvidersApi({store, secretBox, core, env, log}) */
function createProvidersApi({store,secretBox,core,env=process.env,log=()=>{},cloudAuth=null}){
 const repo=store.repo('providers');
 const setting=(key,fallback=null)=>store.settings.get(key,fallback);
 const info=row=>({id:row.id,kind:row.kind,model:row.model,...(row.label?{label:row.label}:{}),...(row.baseUrl?{baseUrl:row.baseUrl}:{}),hasKey:Boolean(row.keyBlob),...(row.keyLast4?{keyLast4:row.keyLast4}:{}),...(isLocalRow(row)?{local:true}:{})});
 const decrypt=row=>{if(!row.keyBlob)return undefined;try{return secretBox.decrypt(row.keyBlob);}catch{return undefined;}};
 const resolved=row=>({id:row.id,kind:row.kind,model:row.model,...(row.baseUrl?{baseUrl:row.baseUrl}:{}),...(row.label?{label:row.label}:{}),apiKey:decrypt(row)});

 /** Opt-in for development and tests: use a key from the environment when no provider is saved (never stored, never shown). */
 function envProvider(){
  // Scripted model (ACIRA_AGENT_MOCK_MODEL, B's mock): no key, any provider will do.
  if(env.ACIRA_AGENT_MOCK_MODEL)return{id:'mock',kind:'openai',model:'mock',apiKey:'mock'};
  if(env.ACIRA_AGENT_ENV_KEYS!=='1')return undefined;
  const kind=ENV_KINDS.find(k=>envKey(env,k));
  const apiKey=kind&&envKey(env,kind);
  if(!kind||!apiKey)return undefined;
  const model=(kind==='google'?'gemini-2.5-flash':kind==='anthropic'?'claude-sonnet-4-5':kind==='openai'?'gpt-5':'openrouter/auto');
  return{id:'env-'+kind,kind,model,apiKey};
 }

 /** (role, providerId?) -> ResolvedProvider | undefined, the shape RuntimeDeps.providers expects. */
 function lookup(role,providerId){
  if(role==='investigator'){
   const chosen=setting('investigator');
   if(chosen&&typeof chosen==='object'&&typeof chosen.providerId==='string'){const row=repo.get(chosen.providerId);if(row)return{...resolved(row),...(typeof chosen.model==='string'&&chosen.model?{model:chosen.model}:{})};}
  }
  const id=providerId||setting('defaultProviderId');
  const row=(id&&repo.get(id))||repo.list()[0];
  return row?resolved(row):envProvider();
 }

 function fromPayload(payload){
  const p=payload&&typeof payload==='object'?payload:{};
  const saved=typeof p.providerId==='string'?repo.get(p.providerId):undefined;
  const kind=KINDS.includes(p.kind)?p.kind:saved&&saved.kind;
  if(!kind)throw fail('Choose a provider.','invalid_args');
  return{id:saved?saved.id:'test',kind,model:text(p.model,200)||(saved&&saved.model)||'',baseUrl:validBaseUrl(p.baseUrl)||(saved&&saved.baseUrl),apiKey:text(p.apiKey,500)||(saved?decrypt(saved):undefined)};
 }

 return{
  lookup,
  list:()=>{const rows=repo.list().map(info);try{if(cloudAuth)rows.push(...cloudAuth.providerEntries());}catch{/* offline */}if(!rows.length){const e=envProvider();if(e)rows.push({id:e.id,kind:e.kind,model:e.model,hasKey:true,local:false});}return rows;},
  save(payload){
   const p=payload&&typeof payload==='object'?payload:{};
   if(!KINDS.includes(p.kind))throw fail('Choose a provider.','invalid_args');
   const model=text(p.model,200);
   if(!model)throw fail('Choose a model.','invalid_args');
   const existing=typeof p.id==='string'&&p.id?repo.get(p.id):undefined;
   if(typeof p.id==='string'&&p.id&&!existing)throw fail('That provider no longer exists.','not_found');
   const row={id:existing?existing.id:'prov-'+crypto.randomUUID(),kind:p.kind,model,createdAt:existing?existing.createdAt:Date.now(),updatedAt:Date.now()};
   const label=text(p.label,60);if(label)row.label=label;
   const baseUrl=validBaseUrl(p.baseUrl);if(baseUrl)row.baseUrl=baseUrl;
   const key=text(p.apiKey,500);
   if(key){row.keyBlob=secretBox.encrypt(key);row.keyLast4=key.slice(-4);if(existing&&existing.keyBlob)secretBox.forget(existing.keyBlob);}
   else if(existing&&existing.keyBlob){row.keyBlob=existing.keyBlob;if(existing.keyLast4)row.keyLast4=existing.keyLast4;}
   repo.put(row);
   if(!setting('defaultProviderId'))store.settings.set('defaultProviderId',row.id);
   return info(row);
  },
  remove(payload){
   const id=payload&&payload.id;
   const row=typeof id==='string'?repo.get(id):undefined;
   if(!row)return{ok:true};
   if(row.keyBlob)secretBox.forget(row.keyBlob);
   repo.delete(row.id);
   if(setting('defaultProviderId')===row.id)store.settings.set('defaultProviderId',(repo.list()[0]||{}).id||null);
   return{ok:true};
  },
  async test(payload){
   if(!core||typeof core.testConnection!=='function')return{ok:false,error:'Testing a connection is not available in this build.'};
   const provider=fromPayload(payload);
   if(!provider.model)return{ok:false,error:'Choose a model first.'};
   try{
    const result=await core.testConnection(provider);
    return{ok:Boolean(result.ok),latencyMs:result.latencyMs,...(result.ok?{}:{error:result.error||'The connection failed.',errorCode:result.errorCode})};
   }catch(error){log('providers.test failed:',error&&error.name);return{ok:false,error:'The connection failed.'};}
  },
  async models(payload){
   if(!core||typeof core.listModels!=='function')return[];
   const provider=fromPayload(payload);
   try{
    const result=await core.listModels(provider);
    return result&&result.ok?result.models.map(m=>m.id):[];
   }catch{return[];}
  },
  async detectLocal(){
   if(!core||typeof core.detectLocalProviders!=='function')return[];
   try{
    const found=await core.detectLocalProviders();
    return found.filter(item=>item.reachable).map(item=>({kind:item.kind,baseUrl:item.baseUrl,models:(item.models||[]).map(m=>m.id)}));
   }catch{return[];}
  },
 };
}

module.exports={createProvidersApi,validBaseUrl,KINDS};
