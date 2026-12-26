'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// SecretBox over Electron safeStorage (Windows DPAPI). API keys are encrypted here and only the cipher string is stored.
// When safeStorage is not available the secret is kept in this process's memory for the session and the "cipher" is an opaque handle:
// nothing readable (and nothing derived from the secret) is ever written to disk, and after a restart the handle simply stops resolving.
const crypto=require('node:crypto');

const OS='v1:',MEMORY='mem:';

function createSecretBox({safeStorage,memory=new Map()}){
 const osAvailable=()=>{try{return Boolean(safeStorage&&safeStorage.isEncryptionAvailable());}catch{return false;}};
 return{
  /** True when secrets survive a restart (OS-level encryption). False means session-only. */
  available:osAvailable,
  encrypt(plain){
   if(typeof plain!=='string'||!plain)throw new Error('Nothing to protect');
   if(osAvailable())return OS+safeStorage.encryptString(plain).toString('base64');
   const handle=MEMORY+crypto.randomUUID();memory.set(handle,plain);return handle;
  },
  decrypt(cipher){
   if(typeof cipher!=='string')throw new Error('Key is not available');
   if(cipher.startsWith(OS)){
    if(!osAvailable())throw new Error('Key is not available');
    try{return safeStorage.decryptString(Buffer.from(cipher.slice(OS.length),'base64'));}catch{throw new Error('Key could not be read');}
   }
   if(cipher.startsWith(MEMORY)){const value=memory.get(cipher);if(value===undefined)throw new Error('Key is not available in this session');return value;}
   throw new Error('Key is not available');
  },
  /** Forget a session-only secret (a removed provider). OS-encrypted blobs are just deleted by their owner. */
  forget(cipher){if(typeof cipher==='string')memory.delete(cipher);},
 };
}

module.exports={createSecretBox};
