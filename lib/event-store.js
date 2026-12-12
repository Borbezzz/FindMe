// Request the original bytes. Compressed Blob responses can return weak ETags that fail If-Match.
import {get,put,del} from '@vercel/blob'

export function createEventStore(storage){
  return {
    async read(path){
      const r=await storage.get(path,{access:'private',useCache:false,headers:{'Accept-Encoding':'identity'}})
      if(!r||r.statusCode===404)return null
      if(r.statusCode!==200||!r.blob?.etag)throw new Error('event_unavailable')
      return {data:Buffer.from(await new Response(r.stream).arrayBuffer()),tag:r.blob.etag}
    },
    async write(path,data,tag){
      await storage.put(path,data,{access:'private',addRandomSuffix:false,ttlDays:1,
        contentType:Buffer.isBuffer(data)?'image/jpeg':'application/json',
        ...(tag?{allowOverwrite:true,ifMatch:tag}:{})})
    },
    async remove(paths,tag){
      if(tag)await storage.del(paths[0],{ifMatch:tag})
      else await storage.del(paths)
    }
  }
}

export const store=createEventStore({get,put,del})
