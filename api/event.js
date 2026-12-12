import {get,put,del,BlobPreconditionFailedError} from '@vercel/blob'
import {events,Problem} from '../lib/events.js'

const store={
  async read(path){
    const r=await get(path,{access:'private',useCache:false})
    if(!r||r.statusCode!==200)return null
    return {data:Buffer.from(await new Response(r.stream).arrayBuffer()),tag:r.blob.etag}
  },
  async write(path,data,tag){
    await put(path,data,{access:'private',addRandomSuffix:false,ttlDays:1,
      contentType:Buffer.isBuffer(data)?'image/jpeg':'application/json',
      ...(tag?{allowOverwrite:true,ifMatch:tag}:{})})
  },
  async remove(paths,tag){
    if(tag)await del(paths[0],{ifMatch:tag})
    else await del(paths)
  }
}

export default async function handler(req,res){
  res.setHeader('Cache-Control','private, no-store')
  if(req.method!=='POST')return res.status(405).end()
  if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return res.status(415).end()
  if(!process.env.FINDME_HOST_CODE || !(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID))
    return res.status(503).json({error:'Hosted albums are disabled. Use the on-device finder instead.'})
  try{
    const result=await events(store,process.env.FINDME_HOST_CODE)(req.body)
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
