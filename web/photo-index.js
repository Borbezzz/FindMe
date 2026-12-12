import {model,validFace} from './descriptor.js'

export const albumLimit=500
const text=value=>new TextEncoder().encode(value)
function base64(buffer){
  const bytes=new Uint8Array(buffer)
  let value=''
  for(let i=0;i<bytes.length;i+=8192)value+=String.fromCharCode(...bytes.subarray(i,i+8192))
  return btoa(value)
}
const decode=value=>Uint8Array.from(atob(value),c=>c.charCodeAt(0))
export const randomId=()=>Array.from(crypto.getRandomValues(new Uint8Array(24)),b=>b.toString(16).padStart(2,'0')).join('')

// The code is a private bearer credential, equivalent to the old bookmarked URL.
export function organiserCode({event,secret}){
  return base64(Uint8Array.from((event+secret).match(/../g),b=>parseInt(b,16))).replaceAll('+','-').replaceAll('/','_')
}
export function readCode(value){
  const code=value.trim()
  if(!/^[a-zA-Z0-9_-]{64}$/.test(code))throw new Error('Paste the full organiser code from your event.')
  const hex=Array.from(decode(code.replaceAll('-','+').replaceAll('_','/')),b=>b.toString(16).padStart(2,'0')).join('')
  return {event:hex.slice(0,48),secret:hex.slice(48)}
}

async function indexKey({event,secret}){
  const key=await crypto.subtle.importKey('raw',text(secret),'HKDF',false,['deriveKey'])
  return crypto.subtle.deriveKey({name:'HKDF',salt:text(event),hash:'SHA-256',info:text('FindMe album index v1')},
    key,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])
}
const params=(event,id,iv)=>({name:'AES-GCM',iv,additionalData:text([model,event,id].join('/'))})
export async function sealIndex(auth,id,faces){
  if(faces.length>150||!faces.every(validFace))throw new Error('Could not index these faces.')
  const raw=new Float32Array(faces.length*128)
  const iv=crypto.getRandomValues(new Uint8Array(12))
  try{
    faces.forEach((f,i)=>raw.set(f,i*128))
    const box=await crypto.subtle.encrypt(params(auth.event,id,iv),await indexKey(auth),raw)
    return {model,iv:base64(iv),box:base64(box)}
  }finally{raw.fill(0)}
}
export async function openIndex(auth,id,record){
  if(record.model!==model)throw new Error('Different model version.')
  const bytes=await crypto.subtle.decrypt(params(auth.event,id,decode(record.iv)),await indexKey(auth),decode(record.box))
  if(bytes.byteLength%512||bytes.byteLength>150*512)throw new Error('Invalid photo index.')
  return Array.from({length:bytes.byteLength/512},(_,i)=>new Float32Array(bytes,i*512,128))
}
