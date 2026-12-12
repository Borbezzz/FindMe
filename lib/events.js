import {randomBytes,createHash,timingSafeEqual} from 'node:crypto'

const key=()=>randomBytes(24).toString('hex')
const valid=x=>typeof x==='string' && /^[0-9a-f]{48}$/.test(x)
const hash=x=>createHash('sha256').update(x).digest('hex')
const hour=3600000
export class Problem extends Error {
  constructor(status,message){super(message);this.status=status}
}
function check(ok,status=404,message='This link is unavailable or has expired.'){
  if(!ok)throw new Problem(status,message)
}

function decodePhoto(jpeg){
  check(typeof jpeg==='string'&&jpeg.length<=4000000,413,'Choose a smaller photo.')
  const image=Buffer.from(jpeg,'base64')
  check(image.length>16 && image.readUIntBE(0,3)===0xffd8ff && image.readUInt16BE(image.length-2)===0xffd9,400,'Expected a JPEG image.')
  return image
}
function selection(input,data){
  const ids=input.photos
  check(Array.isArray(ids)&&ids.length>0&&ids.length<=30&&ids.every(id=>data.photos.includes(id)),400,'Select photos from this event.')
  return [...new Set(ids)]
}

// Storage adapters return {data: Buffer, tag: string} or null.
// Conditional writes prevent concurrent uploads overwriting the same album.
export function events(store,hostCode,now=Date.now){
  return async function request(input){
    check(input && typeof input==='object',400,'Expected an event request.')
    const {action,event,secret,id}=input
    if(action==='create'){
      check(hostCode && typeof input.code==='string' &&
        timingSafeEqual(Buffer.from(hash(hostCode)),Buffer.from(hash(input.code))),403,'Check your host code.')
      const name=typeof input.name==='string' && input.name.trim()
      check(name && name.length<=64,400,'Use an event name of up to 64 characters.')
      const event=key(),host=key(),contributor=key()
      const data={name,host:hash(host),contributor,invitations:key(),requests:[],expires:now()+24*hour,photos:[],galleries:[]}
      await store.write(event+'/info',JSON.stringify(data))
      return {event,secret:host}
    }
    check(valid(event)&&valid(secret))
    const path=event+'/info'
    const entry=await store.read(path)
    check(entry)
    const data=JSON.parse(entry.data.toString())
    check(now()<data.expires)
    const host=data.host===hash(secret)
    const upload=data.contributor===secret
    data.requests??=[]
    const invite=data.invitations===secret
    const guest=data.requests.find(r=>r.hash===hash(secret))
    const gallery=data.galleries.find(g=>g.hash===hash(secret)&&g.expires>now())
    check(host||upload||gallery||guest||invite)
    const photos=host?data.photos:gallery?.photos||(guest?.until>now()?guest.photos:[])
    const save=()=>store.write(path,JSON.stringify(data),entry.tag)
    if(action==='view'){
      const role=host?'host':upload?'upload':invite?'invite':guest?'guest':'gallery'
      const result={name:data.name,role,photos,expires:gallery?.expires||data.expires}
      if(host){
        result.contributor=data.contributor
        result.requests=data.requests.map(({id,label,ref,until})=>({id,label,selfie:!!ref,shared:until>now()}))
      }
      if(guest)result.until=guest.until
      return result
    }
    if(action==='request'){
      check(invite)
      check(data.requests.length<30,409,'This event has reached 30 requests.')
      const label=typeof input.label==='string'&&input.label.trim()
      check(label&&label.length<=60,400,'Add a short name for the host.')
      const access=key(),request={id:key(),label,hash:hash(access),photos:[],until:0}
      if(input.jpeg!=null){
        check(input.consent===true,400,'Consent is required to send a selfie.')
        request.ref=key()
        await store.write(event+'/'+request.ref,decodePhoto(input.jpeg))
      }
      data.requests.push(request)
      try{await save()}catch(err){
        if(request.ref)await store.remove([event+'/'+request.ref])
        throw err
      }
      return {event,secret:access}
    }
    if(action==='withdraw'){
      check(guest)
      data.requests=data.requests.filter(r=>r!==guest)
      await save()
      if(guest.ref)await store.remove([event+'/'+guest.ref])
      return {ok:true}
    }
    if(action==='photo'){
      check(valid(id)&&photos.includes(id))
      const file=await store.read(event+'/'+id)
      check(file)
      return file.data
    }
    if(action==='upload'){
      check((host||upload)&&input.consent===true)
      check(data.photos.length<30,409,'This album has reached 30 photos.')
      const image=decodePhoto(input.jpeg)
      const photo=key(),file=event+'/'+photo
      await store.write(file,image)
      data.photos.push(photo)
      try{await save()}catch(err){await store.remove([file]);throw err}
      return {ok:true}
    }
    check(host)
    if(action==='invite'){
      if(!data.invitations){data.invitations=key();await save()}
      return {event,secret:data.invitations}
    }
    if(['reference','approve','dismiss'].includes(action)){
      const request=data.requests.find(r=>r.id===id)
      check(request)
      if(action==='reference'){
        check(request.ref)
        const file=await store.read(event+'/'+request.ref)
        check(file)
        return file.data
      }
      const ref=request.ref
      if(action==='approve'){
        check(input.verified===true,400,'Confirm the guest and selected photos first.')
        request.photos=selection(input,data)
        request.until=Math.min(now()+hour,data.expires)
        delete request.ref
      }else data.requests=data.requests.filter(r=>r!==request)
      await save()
      if(ref)await store.remove([event+'/'+ref])
      return {ok:true}
    }
    if(action==='remove'){
      const removed=new Set(selection(input,data))
      for(const group of [data,...data.requests,...data.galleries])
        group.photos=group.photos.filter(p=>!removed.has(p))
      await save()
      await store.remove([...removed].map(p=>event+'/'+p))
      return {ok:true}
    }
    if(action==='share'){
      const selected=selection(input,data)
      data.galleries=data.galleries.filter(g=>g.expires>now())
      check(data.galleries.length<50,409,'Revoke existing links before sharing more.')
      const view=key(),expires=Math.min(now()+hour,data.expires)
      data.galleries.push({hash:hash(view),photos:selected,expires})
      await save()
      return {event,secret:view,expires}
    }
    if(action==='revoke'){
      data.galleries=[]
      data.contributor=key()
      data.invitations=key()
      const refs=data.requests.filter(r=>r.ref).map(r=>event+'/'+r.ref)
      data.requests=[]
      await save()
      if(refs.length)await store.remove(refs)
      return {ok:true}
    }
    if(action==='delete'){
      await store.remove([path],entry.tag)
      const all=data.photos.concat(data.requests.map(r=>r.ref).filter(Boolean))
      if(all.length)await store.remove(all.map(p=>event+'/'+p))
      return {ok:true}
    }
    throw new Problem(400,'Unknown action.')
  }
}
