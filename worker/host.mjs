// Run on the organiser's computer. Accept the secret on stdin only.
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {setTimeout as sleep} from 'node:timers/promises'
import {album} from '../web/album.js'
import {readCode} from '../web/photo-index.js'

const origin='https://findme-shipmas.vercel.app'
export function credentials(input){
  const value=input.trim()
  if(!value.startsWith('https://'))return readCode(value)
  const url=new URL(value)
  const params=new URLSearchParams(url.hash.slice(1))
  const event=params.get('event'),secret=params.get('secret')
  if(url.origin!==origin||url.pathname!=='/event.html'||![event,secret].every(v=>/^[a-f0-9]{48}$/.test(v)))
    throw new Error('Invalid organiser link')
  return {event,secret}
}

function client(auth){
  return async(action,body={})=>{
    if(!['view','indexes','search','albumResult'].includes(action))throw new Error('Unsupported action')
    const res=await fetch(origin+'/api/event',{
      method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(45000),
      headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,action,...auth})
    })
    if(!res.ok)throw Object.assign(new Error('Event unavailable'),{status:res.status})
    return res.json()
  }
}

export function matcher(auth,api=client(auth)){
  const library=album(auth,api)
  async function check(){
    const data=await api('view')
    if(data.role!=='host'||!Number.isFinite(data.expires))throw Object.assign(new Error('Host required'),{status:403})
    const active=data.requests.some(r=>r.search&&r.albumSearch)
    const state={expires:data.expires,active}
    const indexed=new Set(data.indexed)
    // Only the upload page can index a photo. Never request an original here.
    if(!active||data.uploading||!data.photos.length||data.photos.some(id=>!indexed.has(id))){
      library.clear()
      return state
    }
    try{
      await library.load(data,()=>{})
      return {...state,finished:await library.finishSearches(data)}
    }finally{library.clear()}
  }
  return check
}

async function run(){
  const check=matcher(credentials(readFileSync(0,'utf8')))
  const once=process.argv.includes('--once')
  let expires=Date.now()+86400000,idle=0,failures=0,connected=false
  while(Date.now()<expires){
    let delay
    try{
      const state=await check()
      if(!connected)console.log('Connected to the event. Matching runs on this computer.')
      connected=true
      expires=Math.min(expires,state.expires)
      idle=state.active?0:idle+1
      failures=0
      delay=state.active?2000:idle<90?4000:10000
      if(once&&state.finished===false)throw new Error('Retry needed')
    }catch(error){
      if(once||[403,404].includes(error.status))throw error
      if(!failures++)console.error('Connection interrupted. Retrying.')
      connected=false
      delay=Math.min(60000,2000*2**Math.min(failures,5))
    }
    if(once)break
    await sleep(Math.max(0,Math.min(delay,expires-Date.now())))
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  run().catch(()=>{
    console.error('Matching stopped. Check the event, organiser link and connection.')
    process.exitCode=1
  })
}
