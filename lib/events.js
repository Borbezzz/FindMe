import {albumLimit} from '../web/photo-index.js'
import {validScores} from './shot-groups.js'
import {model} from '../web/descriptor.js'
import {stageCleanup,recoverCleanup} from './event-cleanup.js'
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

function binary(value,...sizes){
  check(typeof value==='string'&&value.length<=1400,400,'Invalid private search data.')
  const decoded=Buffer.from(value,'base64')
  check(sizes.includes(decoded.length)&&decoded.toString('base64')===value,400,'Invalid private search data.')
  return value
}
function hostKeys({pub,iv,wrapped}){
  return {pub:binary(pub,65),iv:binary(iv,12),wrapped:binary(wrapped,154,83)}
}
function packet({model:version,peer,iv,box}){
  check(version===model,400,'Use the current FindMe model.')
  return {model,peer:binary(peer,65),iv:binary(iv,12),box:binary(box,528,1040)}
}

// Each encrypted photo contains 0–150 descriptors plus an AES-GCM tag.
function indexPacket(value){
  check(value?.model===model&&typeof value.box==='string'&&value.box.length<=102424,400,'Invalid photo index.')
  const payload=Buffer.from(value.box,'base64')
  check(payload.length>=16&&payload.length<=76816&&(payload.length-16)%512===0&&
    payload.toString('base64')===value.box,400,'Invalid photo index.')
  return {model,iv:binary(value.iv,12),box:value.box}
}
function decodePhoto(jpeg){
  check(typeof jpeg==='string'&&jpeg.length<=4000000,413,'Choose a smaller photo.')
  const image=Buffer.from(jpeg,'base64')
  check(image.length>16 && image.readUIntBE(0,3)===0xffd8ff && image.readUInt16BE(image.length-2)===0xffd9,400,'Expected a JPEG image.')
  return image
}
function selection(input,data){
  const ids=input.photos
  check(Array.isArray(ids)&&ids.length>0&&ids.length<=albumLimit&&ids.every(id=>data.photos.includes(id)),400,'Select photos from this event.')
  return [...new Set(ids)]
}

// The release and its outstanding notification share one conditional write.
// A lost acknowledgement can safely retry the same dispatch ID.
async function handoff(store,event,request,now,notifyApproved){
  const {release,grantId}=request
  if(!release?.notificationPending||!grantId)return false
  if(request.until>now()){
    const status=await notifyApproved?.({eventId:event,grantId,approvalId:release.id,late:release.late})
    if(!['queued','sent','duplicate','cancelled'].includes(status))return false
  }
  const path=event+'/info',entry=await store.read(path)
  if(!entry)return false
  const data=JSON.parse(entry.data.toString())
  const current=data.requests.find(r=>r.id===request.id&&r.grantId===grantId)?.release
  if(current?.id!==release.id||!current.notificationPending)return false
  delete current.notificationPending
  await store.write(path,JSON.stringify(data),entry.tag)
  return true
}

// Private runner only. Never accept release IDs, secrets or URLs from a client.
export async function recoverApprovals(store,event,now,notifyApproved){
  const entry=await store.read(event+'/info')
  let processed=0,failed=0
  if(entry){
    const data=JSON.parse(entry.data.toString())
    for(const request of data.requests||[]){
      if(!request.release?.notificationPending)continue
      try{
        if(await handoff(store,event,request,now,notifyApproved))processed++
      }catch{failed++}
    }
  }
  return {processed,failed}
}

// Storage adapters return {data: Buffer, tag: string} or null.
// Conditional writes prevent concurrent uploads overwriting the same album.
export function events(store,hostCode,now=Date.now,{notifyApproved,revoke,group}={}){
  return async function request(input){
    check(input && typeof input==='object',400,'Expected an event request.')
    const {action,event,secret,id}=input
    if(action==='create'){
      check(hostCode && typeof input.code==='string' &&
        timingSafeEqual(Buffer.from(hash(hostCode)),Buffer.from(hash(input.code))),403,'Check your host code.')
      const name=typeof input.name==='string' && input.name.trim()
      check(name && name.length<=64,400,'Use an event name of up to 64 characters.')
      const event=key(),host=key()
      const data={name,host:hash(host),invitations:key(),requests:[],expires:now()+24*hour,photos:[],galleries:[]}
      if(input.sharedAlbum===true)data.sharedAlbum=true
      if(input.cover){
        const bytes=decodePhoto(input.cover)
        data.cover=key()
        await store.write(event+'/'+data.cover,bytes)
      }
      try{await store.write(event+'/info',JSON.stringify(data))}
      catch(err){if(data.cover)await store.remove([event+'/'+data.cover]);throw err}
      return {event,secret:host}
    }
    check(valid(event)&&valid(secret))
    const path=event+'/info'
    const entry=await store.read(path)
    check(entry)
    const data=JSON.parse(entry.data.toString())
    check(!data.deleted&&now()<data.expires)
    const host=data.host===hash(secret)
    data.requests??=[]
    // Resume selfies submitted before automatic matching was enabled. A prior
    // delivery, withdrawal or timeout is final. Recheck the chat at release.
    for(const r of data.requests){
      if(r.albumSearch||!r.ref||r.until||r.release||!(r.searchUntil>now()))continue
      if(!r.grantId){
        if(!data.testSender&&!r.viaMessage)r.albumSearch=true
        continue
      }
      const grant=data.grants?.find(g=>g.id===r.grantId&&g.requestId===r.id)
      if(grant?.expiresAt>now()&&(!data.testSender||grant.testOnly))r.albumSearch=true
    }
    const camera=data.grants?.find(g=>g.camera?.hash===hash(secret)&&g.camera.until>now()&&!g.requestId)
    // Album links are independent. Never broaden old invites or private camera grants.
    const album=!data.testSender&&data.albumInvite===secret
    const invite=album||data.invitations===secret||!!camera
    const guest=data.requests.find(r=>r.hash===hash(secret))
    const release=data.requests.find(r=>r.release?.secret===secret&&r.until>now())
    const gallery=release?{photos:release.photos,expires:release.until}:data.galleries.find(g=>g.hash===hash(secret)&&g.expires>now())
    const linked=camera||data.grants?.find(g=>g.id===(guest||release)?.grantId)
    if((guest||release)?.grantId)check(linked)
    if(linked){
      const scope=await store.read(linked.scopePath)
      const state=scope&&JSON.parse(scope.data.toString())
      check(state?.active?.grantId===linked.id&&state.through<linked.issuedAt)
    }
    check(host||gallery||guest||invite)
    const photos=(host||album)?data.photos:gallery?.photos||(guest?.until>now()?guest.photos:[])
    const save=()=>store.write(path,JSON.stringify(data),entry.tag)
    const detach=r=>{
      if(r.grantId)data.grants=data.grants.filter(g=>g.id!==r.grantId)
    }
    const commitCleanup=async (files=[],grants=[],deleting=false)=>{
      const record=deleting?{deleted:true,cleanup:data.cleanup}:data
      if(files.length||grants.length||deleting)stageCleanup(record,files,grants,now())
      await store.write(path,JSON.stringify(record),entry.tag)
      if(record.cleanup){
        try{
          const result=await recoverCleanup(store,event,revoke)
          if(result.failed)return {ok:true,cleanupPending:true}
        }catch{return {ok:true,cleanupPending:true}}
      }
      return {ok:true}
    }
    if(action==='cover'){
      check(data.cover)
      const file=await store.read(event+'/'+data.cover)
      check(file)
      return file.data
    }
    if(action==='reopen'){
      check(host,403,'Use the private organiser link or code for this event.')
      return {role:'host'}
    }
    if(action==='view'){
      const role=host?'host':invite?'invite':guest?'guest':'gallery'
      const result={name:data.name,role,photos,expires:gallery?.expires||data.expires}
      if(data.cover)result.cover=true
      if(host){
        if(data.testSender)result.testOnly=true
        else if(data.sharedAlbum)result.sharedAlbum=true
        if(data.uploadingUntil>now())result.uploading=true
        result.indexed=photos.filter(id=>data.indexes?.[id])
        if(group&&photos.length<=30)result.groupChecks=3-(data.groupRuns||0)
        result.requests=data.requests.filter(r=>!r.automatic).map(({id,label,searchUntil,until,release,photos,viaMessage,grantId,albumSearch})=>({
          ...(albumSearch?{albumSearch:true}:{}),
          ...(viaMessage?{direct:true,auto:!!data.testSender&&!!data.grants?.find(g=>g.id===grantId&&g.testOnly)}:{}),
          id,label,search:searchUntil>now(),expired:!!searchUntil&&searchUntil<=now(),shared:until>now(),
          ...(release&&until<=now()?{renewalPhotos:photos}:{})
        }))
      }
      if(album){
        result.sharedAlbum=true
        // The prepared text needs request access only, even from the shared album.
        result.joinSecret=data.invitations
      }
      if(invite){
        if(data.testSender&&!camera?.testOnly)result.phoneOnly=true
        else result.pub=data.keys?.pub
      }
      if(invite&&!camera)result.canText=true
      if(guest){
        result.until=guest.until
        result.searchUntil=guest.searchUntil
        if(guest.albumSearch){
          result.albumSearch=true
          if(guest.noMatch&&guest.until>now())result.noMatch=true
        }
      }
      return result
    }
    if(action==='request'){
      check(invite)
      check(!data.testSender||camera?.testOnly,403,'Use the registered phone for this test.')
      data.requests=data.requests.filter(r=>!(r.albumSearch&&!r.grantId&&r.until&&r.until<=now()))
      check(data.requests.length<30,409,'This event has reached 30 requests.')
      const access=key(),request={id:key(),albumSearch:true,hash:hash(access),photos:[],until:0}
      check(!Object.hasOwn(input,'jpeg'),400,'Selfie uploads are disabled. Refresh this page.')
      check(data.keys&&input.search&&input.consent===true,400,'A selfie search and consent are required.')
      const payload=packet(input.search)
      request.ref=key()
      request.searchUntil=Math.min(data.expires,now()+hour)
      await store.write(event+'/'+request.ref,JSON.stringify(payload))
      if(camera){
        request.grantId=camera.id
        camera.requestId=request.id
        delete camera.camera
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
      detach(guest)
      data.requests=data.requests.filter(r=>r!==guest)
      return commitCleanup(guest.ref?[guest.ref]:[],guest.grantId?[{id:guest.grantId}]:[])
    }
    if(action==='photo'){
      check(valid(id)&&photos.includes(id))
      const file=await store.read(event+'/'+id)
      check(file)
      return file.data
    }
    check(host)
    if(action==='indexes'){
      const ids=selection(input,data)
      check(ids.length<=16,400,'Read up to 16 indexes at a time.')
      return {records:await Promise.all(ids.map(async id=>{
        const ref=data.indexes?.[id]
        const file=ref&&await store.read(event+'/'+ref)
        return {id,record:file?indexPacket(JSON.parse(file.data.toString())):null}
      }))}
    }
    if(action==='upload'||action==='index'){
      const uploading=action==='upload'
      const index=uploading&&input.index===undefined?null:indexPacket(input.index)
      const photo=index?id:key()
      check(valid(photo),400,'Invalid photo ID.')
      if(uploading){
        check(!data.testSender&&input.consent===true)
        check(photos.length<albumLimit,409,'This album has reached '+albumLimit+' photos.')
        check(!photos.includes(photo),409,'Photo already uploaded.')
      }else{
        check(photos.includes(photo))
        if(data.indexes?.[photo])return {ok:true}
      }
      const written=[]
      try{
        if(uploading){
          const file=event+'/'+photo
          await store.write(file,decodePhoto(input.jpeg))
          written.push(file)
          photos.push(photo)
          // Another organiser tab or the local matcher can see each saved photo.
          // Wait for the last file. Release the hold if the upload tab disappears.
          if(input.moreFiles===true)data.uploadingUntil=now()+120000
          else delete data.uploadingUntil
        }
        if(index){
          const ref=key()
          await store.write(event+'/'+ref,JSON.stringify(index))
          written.push(event+'/'+ref)
          data.indexes??={}
          data.indexes[photo]=ref
        }
        await save()
      }catch(err){
        if(written.length)await store.remove(written)
        throw err
      }
      return {ok:true}
    }
    if(action==='group'){
      check(group,503,'Photo grouping is unavailable.')
      check(Array.isArray(input.photos)&&input.photos.length===photos.length&&
        input.photos.every((id,i)=>id===photos[i]),409,'Refresh to check the latest photos.')
      check(validScores(input.scores,photos.length),400,'Choose between 2 and 30 photos.')
      // Reserve the run with the album version before starting a billable VM.
      check((data.groupRuns||0)<3,429,'This event has used its three checks.')
      data.groupRuns=(data.groupRuns||0)+1
      await save()
      const {contrast,differences}=input.scores
      try {
        const groups=await group({contrast,differences})
        return {groups,remaining:3-data.groupRuns}
      }catch{throw new Problem(503,'Could not group photos. You can still review them manually.')}
    }
    if(action==='invite'){
      let changed=false
      const full=input.album===true
      if(full){
        check(!data.testSender,403,'The phone test cannot share an album.')
        check(data.sharedAlbum||input.confirmSharing===true,400,'Confirm everyone agreed to sharing the full album by link.')
        if(!data.albumInvite){data.sharedAlbum=true;data.albumInvite=key();changed=true}
      }else if(!data.invitations){data.invitations=key();changed=true}
      if(!data.keys){
        check(input.keys,400,'Open the event in a secure browser to create a guest link.')
        data.keys=hostKeys(input.keys)
        changed=true
      }
      if(changed)await save()
      return {event,secret:full?data.albumInvite:data.invitations}
    }
    if(['search','approve','dismiss','albumResult'].includes(action)){
      const request=data.requests.find(r=>r.id===id)
      check(request)
      if(action==='search'){
        check(request.ref&&request.searchUntil>now()&&data.keys)
        const file=await store.read(event+'/'+request.ref)
        check(file)
        return {keys:data.keys,search:packet(JSON.parse(file.data.toString()))}
      }
      const ref=request.ref
      const verifyGrant=async()=>{
        const grant=data.grants?.find(g=>g.id===request.grantId)
        check(grant&&grant.requestId===request.id&&grant.expiresAt>now())
        const scope=await store.read(grant.scopePath)
        const binding=scope&&JSON.parse(scope.data.toString())
        check(binding?.active?.grantId===grant.id&&binding.through<grant.issuedAt)
        if(data.testSender)check(grant.testOnly&&data.photos.length===1)
      }
      const deliver=async()=>{
        if(!request.release?.notificationPending)return
        try{await handoff(store,event,request,now,notifyApproved)}
        catch{/* The private drain retries this exact release. */}
      }
      if(action==='albumResult'){
        check(request.albumSearch&&ref&&request.searchUntil>now()&&!request.until&&!request.release)
        if(request.grantId)await verifyGrant()
        // A concurrent upload or removal invalidates this comparison, including an empty result.
        check(!(data.uploadingUntil>now())&&data.photos.length>0&&Array.isArray(input.scanned)&&input.scanned.length===data.photos.length&&
          data.photos.every((photo,i)=>input.scanned[i]===photo&&data.indexes?.[photo]),
          409,'Album changed. Check the updated photos.')
        request.photos=Array.isArray(input.photos)&&!input.photos.length?[]:selection(input,data)
        request.automatic=true
        request.noMatch=!request.photos.length
        request.until=Math.min(now()+hour,data.expires)
        // Only an authenticated chat capture can trigger a message. Both outcomes
        // use the same revocable release and idempotent delivery path.
        if(request.viaMessage){
          check(request.grantId)
          request.release={id:key(),secret:key(),approvedAt:now(),late:false,notificationPending:true}
        }
        delete request.ref
        delete request.searchUntil
        const saved=await commitCleanup([ref])
        await deliver()
        return saved
      }
      const late=!!request.until
      let result={ok:true}
      if(action==='approve'){
        const test=data.testSender&&request.viaMessage&&request.searchUntil>now()&&data.photos.length===1&&
          data.grants?.some(g=>g.id===request.grantId&&g.testOnly)
        check(input.verified===true||(input.automatic===true&&test),400,'Confirm the guest and selected photos first.')
        const next=selection(input,data)
        const previous=new Set(request.photos)
        const added=next.some(photo=>!previous.has(photo))
        const unchanged=!added&&previous.size===next.length
        if(input.renew===true){
          check(unchanged&&request.release,409,'The selection changed. Refresh and review it again.')
          await verifyGrant()
        }else if(unchanged&&request.release&&request.until<=now()){
          throw new Problem(409,'This gallery expired. Refresh and confirm renewal.')
        }
        // Identical approvals retry only the outstanding handoff. Explicit
        // renewal and removal-only edits rotate access without new-photo alerts.
        if(!request.release||!unchanged||input.renew===true){
          request.automatic=!!test&&input.automatic===true
          request.photos=next
          request.until=Math.min(now()+hour,data.expires)
          if(request.grantId)request.release={id:key(),secret:key(),late,approvedAt:now(),notificationPending:added}
          delete request.ref
          delete request.searchUntil
          result=await commitCleanup(ref?[ref]:[])
          if(input.renew===true)result.renewal={event,secret:request.release.secret,expires:request.until}
        }
        await deliver()
      }else{
        detach(request)
        data.requests=data.requests.filter(r=>r!==request)
        return commitCleanup(ref?[ref]:[],request.grantId?[{id:request.grantId}]:[])
      }
      return result
    }
    if(action==='remove'){
      const removed=new Set(selection(input,data))
      for(const r of data.requests)if(r.release&&r.photos.some(id=>removed.has(id)))delete r.release
      for(const group of [data,...data.requests,...data.galleries])
        group.photos=group.photos.filter(p=>!removed.has(p))
      const files=[...removed]
      for(const id of removed)if(data.indexes?.[id]){
        files.push(data.indexes[id])
        delete data.indexes[id]
      }
      return commitCleanup(files)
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
      const grants=data.grants||[]
      data.grants=[]
      data.galleries=[]
      delete data.contributor
      delete data.albumInvite
      data.invitations=key()
      delete data.keys
      const refs=data.requests.filter(r=>r.ref).map(r=>r.ref)
      data.requests=[]
      return commitCleanup(refs,grants)
    }
    if(action==='delete'){
      const all=data.photos.concat(data.cover?[data.cover]:[],Object.values(data.indexes||{}),data.requests.map(r=>r.ref).filter(Boolean))
      return commitCleanup(all,data.grants||[],true)
    }
    throw new Problem(400,'Unknown action.')
  }
}
