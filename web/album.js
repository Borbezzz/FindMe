import {eventFaces,ready} from './match.js'
import {openIndex,sealIndex,randomId} from './photo-index.js'
import {model,rank} from './descriptor.js'
import {openSearch} from './private-search.js'

const wipe=faces=>faces?.forEach(q=>q.fill(0))
const jpegUrl=jpeg=>'data:image/jpeg;base64,'+jpeg

// Keep only this host's decrypted index in memory. A gallery never asks for it.
export function album(auth,api){
  const faces=new Map(),results=new Map()
  let version=0
  const keep=(id,values)=>{
    wipe(faces.get(id))
    faces.set(id,values)
    version++
  }
  function prune(ids){
    for(const [id,values] of faces)if(!ids.has(id)){
      wipe(values)
      faces.delete(id)
      version++
    }
  }
  async function add(jpeg,moreFiles=false){
    const id=randomId()
    await ready()
    const values=await eventFaces(jpegUrl(jpeg))
    try{
      await api('upload',{jpeg,id,moreFiles,index:await sealIndex(auth,id,values),consent:true})
      keep(id,values)
    }catch(error){wipe(values);throw error}
  }
  async function load({photos,indexed=[]},progress,{readSaved=true}={}){
    prune(new Set(photos))
    // Opening the panel only needs the list of indexed photo IDs. Fetch the
    // encrypted measurements on the first search, then reuse them in memory.
    const ids=readSaved ? indexed.filter(id=>!faces.has(id)) : []
    if(ids.length)progress(faces.size,photos.length,true)
    // Keep responses under the function payload limit even for crowded photos.
    // Wait for the group before decrypting, so failed batches leave no background writes.
    for(let i=0;i<ids.length;i+=48){
      const batch=[]
      for(let j=i;j<Math.min(i+48,ids.length);j+=16)
        batch.push(api('indexes',{photos:ids.slice(j,j+16)}))
      for(const {records} of await Promise.all(batch)){
        for(const {id,record} of records)if(record)keep(id,await openIndex(auth,id,record))
        progress(faces.size,photos.length,true)
      }
    }
    // Upgraded albums can have old photos with no saved index yet.
    if(readSaved&&ids.some(id=>!faces.has(id)))throw new Error('Photo index unavailable. Refresh to retry.')
    const saved=new Set(indexed)
    const missing=photos.filter(id=>!saved.has(id)&&!faces.has(id))
    let done=photos.length-missing.length
    if(missing.length)progress(done,photos.length)
    for(const id of missing){
      await ready()
      const url=URL.createObjectURL(await api('photo',{id}))
      try{
        const values=await eventFaces(url)
        await api('index',{id,index:await sealIndex(auth,id,values)})
        keep(id,values)
        progress(++done,photos.length)
      }finally{URL.revokeObjectURL(url)}
    }
  }
  function match(queries){
    try{
      const assets=Array.from(faces,([id,faces])=>({id,faces}))
      return rank({model,queries,assets}).map(hit=>hit.id)
    }finally{wipe(queries)}
  }
  async function scan(requests){
    const active=new Set(requests.filter(r=>r.search).map(r=>r.id))
    for(const id of results.keys())if(!active.has(id))results.delete(id)
    for(const id of active){
      const last=results.get(id)
      if(last?.version===version)continue
      results.delete(id)
      try{
        const {keys,search}=await api('search',{id})
        const queries=await openSearch(auth,keys,search)
        results.set(id,{version,hits:match(queries)})
      }catch{/* A withdrawn or expired request must never reuse an earlier result. */}
    }
  }
  async function finishSearches({photos,requests,uploading}){
    if(uploading)return false
    const pending=requests.filter(item=>item.albumSearch&&item.search)
    if(pending.length&&(!photos.length||photos.some(id=>!faces.has(id))))return false
    await scan(pending)
    let retry=false
    for(const {id} of pending){
      // An empty list is a successful search. A failed read must never send a
      // false no-match message or prevent the next guest from getting photos.
      const hits=results.get(id)?.hits
      if(!hits){retry=true;continue}
      try{await api('albumResult',{id,scanned:photos,photos:hits})}
      catch{retry=true}
    }
    return !retry
  }
  return {add,load,scan,match,finishSearches,hits:id=>results.get(id)?.hits,
    clear(){prune(new Set());results.clear()}}
}

// Start reads near the viewport. Once started, keep the same promise and
// object URL for scrolling, previewing and saving until the tile is removed.
export function photoLoader(api){
  const queue=new Set(),tiles=new Set()
  let running=0
  const observer=new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries){
      if(isIntersecting&&tiles.has(target)&&!target.url)queue.add(target)
      else queue.delete(target)
    }
    drain()
  },{rootMargin:'240px'})
  function drain(){
    while(running<4&&queue.size){
      const tile=queue.values().next().value
      queue.delete(tile)
      if(!tile.isConnected)continue
      running++
      tile.load().catch(()=>{}).finally(()=>{running--;drain()})
    }
  }
  function watch(id,tile,image,{host,browsing}){
    let loading
    tiles.add(tile)
    image.decoding='async'
    tile.load=()=>{
      if(!loading)loading=api('photo',{id}).then(blob=>{
        if(!tiles.has(tile))return
        observer.unobserve(tile)
        queue.delete(tile)
        tile.url=URL.createObjectURL(blob)
        image.src=tile.url
        if(!host&&!browsing)tile.href=tile.url
        return blob
      }).catch(error=>{
        loading=null
        image.classList?.add('unavailable')
        image.alt='Preview unavailable. Refresh to retry.'
        throw error
      })
      return loading
    }
    observer.observe(tile)
  }
  function remove(tile){
    queue.delete(tile)
    tiles.delete(tile)
    observer.unobserve(tile)
    if(tile.url)URL.revokeObjectURL(tile.url)
  }
  return {watch,remove,clear(){
    for(const tile of tiles)remove(tile)
    observer.disconnect()
  }}
}
