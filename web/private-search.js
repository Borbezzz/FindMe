import {checkQueries,model} from './descriptor.js'
const curve={name:'ECDH',namedCurve:'P-256'}
const encode=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes)))
const decode=value=>Uint8Array.from(atob(value),c=>c.charCodeAt(0))
const bytes=value=>new TextEncoder().encode(value)
const pair=()=>crypto.subtle.generateKey(curve,true,['deriveKey'])
const publish=async key=>encode(await crypto.subtle.exportKey('raw',key))
const aes={name:'AES-GCM',length:256}
const params=(event,context,iv)=>({name:aes.name,iv,additionalData:bytes([model,event,context].join('/'))})
async function wrappingKey({event,secret}){
  // The private host address already contains 192 random bits. Separate this use from authentication.
  const key=await crypto.subtle.importKey('raw',bytes(secret),'HKDF',false,['deriveKey'])
  return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:bytes(event),info:bytes('FindMe host wrap v1')},key,aes,false,['encrypt','decrypt'])
}
async function sharedKey(privateKey,peer){
  const peerKey=await crypto.subtle.importKey('raw',decode(peer),curve,false,[])
  return crypto.subtle.deriveKey({name:'ECDH',public:peerKey},privateKey,aes,false,['encrypt','decrypt'])
}
export async function createHostKeys(auth){
  const {privateKey,publicKey}=await pair()
  const pub=await publish(publicKey)
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const raw=await crypto.subtle.exportKey('pkcs8',privateKey)
  try{
    const wrapped=await crypto.subtle.encrypt(params(auth.event,pub,iv),await wrappingKey(auth),raw)
    return {pub,iv:encode(iv),wrapped:encode(wrapped)}
  }finally{new Uint8Array(raw).fill(0)}
}
export async function seal(event,pub,queries){
  checkQueries(queries)
  const {privateKey,publicKey}=await pair()
  const peer=await publish(publicKey)
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const raw=new Float32Array(queries.length*128)
  queries.forEach((q,i)=>raw.set(q,i*128))
  try{
    const encrypted=await crypto.subtle.encrypt(params(event,peer,iv),await sharedKey(privateKey,pub),raw)
    return {model,peer,iv:encode(iv),box:encode(encrypted)}
  }finally{raw.fill(0)}
}
export async function openSearch(auth,keys,packet){
  if(packet.model!==model)throw new Error('Incompatible face model.')
  const raw=await crypto.subtle.decrypt(params(auth.event,keys.pub,decode(keys.iv)),await wrappingKey(auth),decode(keys.wrapped))
  let privateKey
  try{privateKey=await crypto.subtle.importKey('pkcs8',raw,curve,false,['deriveKey'])}
  finally{new Uint8Array(raw).fill(0)}
  const plain=await crypto.subtle.decrypt(params(auth.event,packet.peer,decode(packet.iv)),await sharedKey(privateKey,packet.peer),decode(packet.box))
  const queries=[]
  for(let i=0;i<plain.byteLength;i+=512)queries.push(new Float32Array(plain,i,128))
  checkQueries(queries)
  return queries
}
