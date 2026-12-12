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
      const data={name,host:hash(host),contributor,expires:now()+24*hour,photos:[],galleries:[]}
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
    const gallery=data.galleries.find(g=>g.hash===hash(secret)&&g.expires>now())
    check(host||upload||gallery)
    const photos=host?data.photos:gallery?.photos||[]
    const save=()=>store.write(path,JSON.stringify(data),entry.tag)
    if(action==='view')return {name:data.name,role:host?'host':upload?'upload':'gallery',photos,
      expires:gallery?.expires||data.expires,...(host?{contributor:data.contributor}:{})}
    if(action==='photo'){
      check(valid(id)&&photos.includes(id))
      const file=await store.read(event+'/'+id)
      check(file)
      return file.data
    }
    if(action==='upload'){
      check((host||upload)&&input.consent===true)
      check(data.photos.length<30,409,'This album has reached 30 photos.')
      check(typeof input.jpeg==='string'&&input.jpeg.length<=4000000,413,'Choose a smaller photo.')
      const image=Buffer.from(input.jpeg,'base64')
      check(image.length>16 && image.readUIntBE(0,3)===0xffd8ff && image.readUInt16BE(image.length-2)===0xffd9,400,'Expected a JPEG image.')
      const photo=key(),file=event+'/'+photo
      await store.write(file,image)
      data.photos.push(photo)
      try{await save()}catch(err){await store.remove([file]);throw err}
      return {ok:true}
    }
    check(host)
    if(action==='share'){
      const selected=input.photos
      check(Array.isArray(selected)&&selected.length>0&&selected.length<=30&&selected.every(id=>data.photos.includes(id)),400,'Select photos from this event.')
      data.galleries=data.galleries.filter(g=>g.expires>now())
      check(data.galleries.length<50,409,'Revoke existing links before sharing more.')
      const view=key(),expires=Math.min(now()+hour,data.expires)
      data.galleries.push({hash:hash(view),photos:[...new Set(selected)],expires})
      await save()
      return {event,secret:view,expires}
    }
    if(action==='revoke'){
      data.galleries=[]
      data.contributor=key()
      await save()
      return {ok:true}
    }
    if(action==='delete'){
      await store.remove([path],entry.tag)
      if(data.photos.length)await store.remove(data.photos.map(p=>event+'/'+p))
      return {ok:true}
    }
    throw new Problem(400,'Unknown action.')
  }
}
