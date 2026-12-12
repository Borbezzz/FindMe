// https://docs.linqapp.com/channel/imessage/guides/messaging/sending-messages/
export const maxUrlPhotos=40
// Saved plans and conversations from before automatic delivery still use three.
export const legacyPageSize=3

const limit=10*1024*1024
const root='https://api.linqapp.com/api/partner/v3/attachments/'
export const validMediaId=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)
export function imagePart({id,mime_type,size_bytes}){
  if(validMediaId(id)&&['image/jpeg','image/png'].includes(mime_type)&&
    Number.isSafeInteger(size_bytes)&&size_bytes>0&&size_bytes<=limit)return {type:'media',id}
  return {type:'media'}
}

// Never use a URL from a webhook. Credentials go to the metadata API only.
export function attachments({apiKey,fetchImpl=fetch,timeoutMs=6000}){
  const options=()=>({cache:'no-store',redirect:'error',signal:AbortSignal.timeout(timeoutMs)})
  async function api(id,method){
    if(!validMediaId(id))throw Error('invalid_attachment')
    const res=await fetchImpl(root+id,{...options(),method,headers:{Authorization:'Bearer '+apiKey}})
    if(!res.ok&&!(method==='DELETE'&&res.status===404))throw Error('attachment_unavailable')
    return res
  }
  async function read(id,check){
    await check()
    const meta=await (await api(id,'GET')).json()
    // Linq can report a stale upload status for delivered inbound media.
    // Check the signed-in metadata, CDN origin and exact byte count instead.
    if(meta.id!==id||meta.status==='failed'||!imagePart({...meta,mime_type:meta.content_type}).id)
      throw Error('invalid_attachment')
    const url=new URL(meta.download_url)
    if(url.origin!=='https://cdn.linqapp.com'||url.username||url.password)throw Error('invalid_attachment')
    await check()
    const res=await fetchImpl(url.href,options())
    if(!res.ok||!res.body||Number(res.headers.get('content-length'))>limit)throw Error('attachment_unavailable')
    const bytes=Buffer.alloc(meta.size_bytes)
    let length=0
    for await(const chunk of res.body){
      if(length+chunk.length>bytes.length){bytes.fill(0);throw Error('invalid_attachment')}
      bytes.set(chunk,length)
      length+=chunk.length
    }
    if(length!==bytes.length){bytes.fill(0);throw Error('invalid_attachment')}
    return bytes
  }
  return {read,async remove(id){const res=await api(id,'DELETE');await res.body?.cancel()}}
}
