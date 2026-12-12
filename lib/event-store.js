import {get,put,del} from '@vercel/blob'

export const store={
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
