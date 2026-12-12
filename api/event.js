import {findGroups,groupingEnabled} from '../lib/shot-groups.js'
import {store} from '../lib/event-store.js'
import {BlobPreconditionFailedError} from '@vercel/blob'
import {events,Problem} from '../lib/events.js'
import {notifyApproved,revoke,messagingEnabled} from '../lib/linq/deployment.js'

export default async function handler(req,res){
  res.setHeader('Cache-Control','private, no-store')
  if(req.method!=='POST')return res.status(405).end()
  if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return res.status(415).end()
  if(!process.env.FINDME_HOST_CODE || !(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID))
    return res.status(503).json({error:'Hosted albums are disabled. Use the on-device finder instead.'})
  try{
    const result=await events(store,process.env.FINDME_HOST_CODE,Date.now,{notifyApproved,revoke,
      group:groupingEnabled(process.env)?findGroups:undefined})(req.body)
    if((req.body.action==='invite'||result.canText) && messagingEnabled(process.env) && /^\+[1-9]\d{6,14}$/.test(process.env.LINQ_NUMBER)){
      result.line=process.env.LINQ_NUMBER
      result.sandbox=process.env.LINQ_MODE==='sandbox'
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
