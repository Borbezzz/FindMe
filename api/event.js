import {createHmac} from 'node:crypto'
import {findGroups,groupingEnabled} from '../lib/shot-groups.js'
import {store} from '../lib/event-store.js'
import {BlobPreconditionFailedError} from '@vercel/blob'
import {events,Problem} from '../lib/events.js'
import {notifyApproved,revoke,messagingEnabled,deployedBridge,testPhoneOnly} from '../lib/linq/deployment.js'

// New hosts need only a name. Bound anonymous creation without retaining IPs.
// The legacy creation code still works for private provisioning.
async function reserveCreation(req,env){
  if(!env.VERCEL_ENV||!env.FINDME_PRIVATE_ORIGIN||req.headers.origin!==env.FINDME_PRIVATE_ORIGIN)
    throw new Problem(403,'Create the event from FindMe.')
  const day=Math.floor(Date.now()/86400000)
  const source=req.headers['x-vercel-forwarded-for']||req.headers['x-forwarded-for']||req.socket?.remoteAddress
  if(!source)throw new Problem(403,'Open FindMe in a browser and retry.')
  const key=createHmac('sha256',env.FINDME_HOST_CODE).update(day+':'+source.split(',')[0]).digest('hex')
  const path='limits/events-'+day
  const entry=await store.read(path)
  const counts=entry?JSON.parse(entry.data.toString()):{total:0}
  if(counts.total>=60||counts[key]>=10)throw new Problem(429,'Event creation limit reached. Reopen an existing event or try tomorrow.')
  counts.total++
  counts[key]=(counts[key]||0)+1
  await store.write(path,JSON.stringify(counts),entry?.tag)
}

export default async function handler(req,res){
  res.setHeader('Cache-Control','private, no-store')
  if((req.method==='GET'||req.method==='HEAD')&&req.query?.photo){
    try{
      const bytes=await deployedBridge().media(req.query.photo)
      res.setHeader('Content-Type','image/jpeg')
      res.setHeader('Content-Length',String(bytes.length))
      return res.end(req.method==='HEAD'?undefined:bytes)
    }catch{return res.status(404).end()}
  }
  if(req.method!=='POST')return res.status(405).end()
  if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return res.status(415).end()
  if(!process.env.FINDME_HOST_CODE || !(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID))
    return res.status(503).json({error:'Hosted albums are disabled. Use the on-device finder instead.'})
  try{
    let input=req.body
    if(input?.action==='create'&&input.code===undefined){
      if(typeof input.name!=='string'||!input.name.trim()||input.name.trim().length>64)
        throw new Problem(400,'Enter an event name.')
      await reserveCreation(req,process.env)
      input={...input,code:process.env.FINDME_HOST_CODE}
    }
    const result=await events(store,process.env.FINDME_HOST_CODE,Date.now,{notifyApproved,revoke,
      group:groupingEnabled(process.env)?findGroups:undefined})(input)
    if((req.body.action==='invite'||result.canText||result.role==='host') && messagingEnabled(process.env) && /^\+[1-9]\d{6,14}$/.test(process.env.LINQ_NUMBER)){
      result.line=process.env.LINQ_NUMBER
      result.sandbox=process.env.LINQ_MODE==='sandbox'
      result.testPhoneOnly=testPhoneOnly(process.env)||!!(result.testOnly||result.phoneOnly)
    }
    if(Buffer.isBuffer(result)){
      res.setHeader('Content-Type','image/jpeg')
      return res.end(result)
    }
    return res.json(result)
  }catch(e){
    if(e instanceof Problem)return res.status(e.status).json({error:e.message})
    if(e instanceof BlobPreconditionFailedError)return res.status(409).json({error:'Another upload arrived. Refresh and retry.'})
    return res.status(500).json({error:'Storage unavailable. Refresh before retrying.'})
  }
}
