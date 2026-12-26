'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Replay frames are encrypted at rest (RP-2). A random 256-bit key is made once; it lives in <agent dir>/frames.key wrapped by the OS (Electron safeStorage through SecretBox:
// Windows DPAPI, so only this Windows account can unwrap it). Each frame file is  "ACF1" | iv(12) | auth tag(16) | AES-256-GCM ciphertext.
// Anyone who copies the frames folder (a backup, a sync tool, another user of the PC) gets noise; the panel gets pictures back through the acira-agent://frames protocol,
// which decrypts them in memory. When the OS cannot wrap a key (safeStorage unavailable) frames stay plain and encryption reports "off" (a key kept only in memory would make
// every frame unreadable after a restart). A frame written before this existed (a JPEG) is read as it is.
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');

const MAGIC=Buffer.from('ACF1'),IV=12,TAG=16;

function createFrameCrypto({dir,secretBox,log=()=>{}}){
 const file=path.join(dir,'frames.key');
 let key=null,tried=false;
 function loadKey(){
  if(tried)return key;
  tried=true;
  try{
   if(!secretBox||!secretBox.available())return key;
   try{
    const cipher=fs.readFileSync(file,'utf8').trim();
    const raw=Buffer.from(secretBox.decrypt(cipher),'base64');
    if(raw.length===32){key=raw;return key;}
   }catch{/* no key yet, or one that cannot be read any more: make a new one */}
   const fresh=crypto.randomBytes(32);
   fs.mkdirSync(dir,{recursive:true});
   fs.writeFileSync(file,secretBox.encrypt(fresh.toString('base64')),{mode:0o600});
   key=fresh;
  }catch(error){log('frame encryption unavailable:',error&&error.message);key=null;}
  return key;
 }
 return{
  /** True when frames written now are encrypted. */
  active:()=>Boolean(loadKey()),
  encrypt(bytes){
   const k=loadKey();
   if(!k||!bytes||!bytes.length)return bytes;
   const iv=crypto.randomBytes(IV),cipher=crypto.createCipheriv('aes-256-gcm',k,iv);
   const body=Buffer.concat([cipher.update(Buffer.from(bytes)),cipher.final()]);
   return Buffer.concat([MAGIC,iv,cipher.getAuthTag(),body]);
  },
  /** The picture bytes of a stored frame: decrypted when it is one of ours, as-is when it is a plain JPEG. A frame that cannot be decrypted throws (the protocol answers 404). */
  decrypt(bytes){
   // RP-2: a PROTECTED frame ("ACP1", sealed by the core to a key the person unlocks at this PC) is never opened here: not for the panel's frames
   // protocol, not for the evidence file, not for a remote channel's approval picture.
   if(bytes&&bytes.length>=4&&Buffer.from(bytes.subarray(0,4)).toString('latin1')==='ACP1')throw new Error('This frame is protected.');
   if(!bytes||bytes.length<MAGIC.length+IV+TAG||!Buffer.from(bytes.subarray(0,MAGIC.length)).equals(MAGIC))return bytes;
   const k=loadKey();
   if(!k)throw new Error('The frame key is not available.');
   const iv=bytes.subarray(MAGIC.length,MAGIC.length+IV),tag=bytes.subarray(MAGIC.length+IV,MAGIC.length+IV+TAG),body=bytes.subarray(MAGIC.length+IV+TAG);
   const decipher=crypto.createDecipheriv('aes-256-gcm',k,iv);decipher.setAuthTag(tag);
   return Buffer.concat([decipher.update(body),decipher.final()]);
  },
  isEncrypted:bytes=>Boolean(bytes&&bytes.length>=MAGIC.length&&Buffer.from(bytes.subarray(0,MAGIC.length)).equals(MAGIC)),
 };
}

module.exports={createFrameCrypto,MAGIC};
