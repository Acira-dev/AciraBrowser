'use strict';
// Pure card validation and redacted metadata. No CVC/PIN, value digest, model
// input, secret logging or storage authority is accepted by this module.
const FIELDS=new Set(['number','cardholder','expiryMonth','expiryYear','nickname']);
const fail=()=>{const error=Error('Enter valid card details. Security codes cannot be saved.');error.code='invalid-card';throw error;};
function clean(value,max){if(value===undefined)return '';if(typeof value!=='string'||value.length>max||/[\x00-\x1f\x7f]/.test(value))fail();return value.trim();}
function validNumber(value){
 if(typeof value!=='string'||value.length>40||!/^[0-9 -]+$/.test(value))fail();
 const number=value.replace(/[ -]/g,'');if(!/^\d{12,19}$/.test(number)||/^(\d)\1+$/.test(number))fail();
 let sum=0,double=false;for(let i=number.length-1;i>=0;i--){let digit=number.charCodeAt(i)-48;if(double){digit*=2;if(digit>9)digit-=9;}sum+=digit;double=!double;}
 if(sum%10)fail();return number;
}
function networkOf(number){
 const first=Number(number.slice(0,2)),four=Number(number.slice(0,4));
 if(number[0]==='4')return 'visa';
 if(first>=51&&first<=55||four>=2221&&four<=2720)return 'mastercard';
 if(first===34||first===37)return 'amex';
 if(number.startsWith('6011')||first===65||Number(number.slice(0,3))>=644&&Number(number.slice(0,3))<=649)return 'discover';
 if(four>=3528&&four<=3589)return 'jcb';
 if(first===36||first===38||first===39||Number(number.slice(0,3))>=300&&Number(number.slice(0,3))<=305)return 'diners';
 if(first===62)return 'unionpay';return 'unknown';
}
function normalizeCard(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!FIELDS.has(key)))fail();
 const number=validNumber(input.number),cardholder=clean(input.cardholder,128),nickname=clean(input.nickname,80);
 if(!Number.isInteger(input.expiryMonth)||input.expiryMonth<1||input.expiryMonth>12||!Number.isInteger(input.expiryYear)||input.expiryYear<2000||input.expiryYear>2199)fail();
 return{number,cardholder,nickname,expiryMonth:input.expiryMonth,expiryYear:input.expiryYear};
}
function metadata(id,payload,now){
 const date=new Date(now),expired=payload.expiryYear<date.getUTCFullYear()||payload.expiryYear===date.getUTCFullYear()&&payload.expiryMonth<date.getUTCMonth()+1;
 return{id,kind:'card',revision:payload.revision,nickname:payload.nickname,network:networkOf(payload.number),last4:payload.number.slice(-4),
  cardholder:payload.cardholder,expiryMonth:payload.expiryMonth,expiryYear:payload.expiryYear,expired,createdAt:payload.createdAt,updatedAt:payload.updatedAt};
}
module.exports={normalizeCard,metadata,networkOf};
