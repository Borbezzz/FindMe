// Server only. The authenticated private-chat consumer supplies the scope and sender.
// No browser endpoint accepts grant IDs as credentials.
import {legacyPageSize,maxUrlPhotos} from './linq/attachments.js'
import {createHash,createHmac,randomBytes} from 'node:crypto'
const hex=x=>typeof x==='string'&&/^[a-f0-9]{48}$/.test(x)
const hash=x=>createHash('sha256').update(x).digest('hex')
const fresh=()=>randomBytes(24).toString('hex')
const minute=60000
function requireValid(ok){if(!ok)throw new Error('Guest access unavailable')}
function opaque(x){requireValid(typeof x==='string'&&x.length>0&&x.length<=512);return x}
function parseInvite(invitation,origin){
  opaque(invitation)
  if(invitation.includes('://')){
    const u=new URL(invitation)
    requireValid(u.origin===origin&&u.pathname==='/event.html')
    const params=new URLSearchParams(u.hash.slice(1))
    return [params.get('event'),params.get('secret')]
  }
  const parts=invitation.split('.')
  requireValid(parts.length===2)
  return parts
}
export function guestBridge({store,origin,signingKey,now=Date.now}){
  requireValid(new URL(origin).origin===origin&&origin.startsWith('https://')&&Buffer.isBuffer(signingKey)&&signingKey.length===32)
  const sign=(...parts)=>createHmac('sha256',signingKey).update(JSON.stringify(parts)).digest('hex').slice(0,48)
  const scopePath=scope=>'linq/scopes/'+sign('scope',opaque(scope))
  const link=(event,secret)=>origin+'/event.html#'+new URLSearchParams({event,secret})
  const save=(path,data,tag)=>store.write(path,JSON.stringify(data),tag)
  const read=async path=>{
    const entry=await store.read(path)
    return entry?{data:JSON.parse(entry.data.toString()),tag:entry.tag}:{data:null}
  }
  const load=async eventId=>{
    requireValid(hex(eventId))
    const entry=await read(eventId+'/info')
    return entry.data?.deleted?{data:null}:entry
  }
  const summary=(eventId,g)=>({eventId,grantId:g.id,expiresAt:g.expiresAt})
  async function lookup({eventId,grantId}){
    const {data,tag}=await load(eventId)
    const grant=data?.grants?.find(g=>g.id===grantId)
    if(!grant||data.expires<=now()||grant.expiresAt<=now())return null
    const {data:index}=await read(grant.scopePath)
    if(!index||index.active?.grantId!==grantId||grant.issuedAt<=index.through)return null
    return {data,tag,grant}
  }
  async function getGrant(ids){
    const state=await lookup(ids)
    return state?summary(ids.eventId,state.grant):null
  }
  async function redeemGuest({invitation,scope,senderHash,operationId,issuedAt}){
    requireValid(Number.isSafeInteger(issuedAt)&&issuedAt<=now()+minute&&issuedAt>now()-24*60*minute)
    const [eventId,secret]=parseInvite(invitation,origin)
    const {data,tag}=await load(eventId)
    requireValid(data&&data.expires>now()&&hex(secret)&&data.keys?.pub&&
      (data.invitations===secret||(!data.testSender&&data.albumInvite===secret)))
    requireValid(!data.testSender||senderHash===data.testSender)
    const path=scopePath(scope)
    const actor=sign('actor',opaque(senderHash))
    const operation=sign('join',opaque(operationId))
    const entry=await read(path)
    const index=entry.data||{through:0}
    requireValid(issuedAt>index.through)
    const prior=index.active
    if(prior&&prior.expiresAt>now()){
      requireValid(prior.actor===actor)
      if(prior.operation!==operation){
        const current=await getGrant(prior)
        if(current){
          requireValid(prior.eventId===eventId)
          return current
        }
        // A fresh JOIN can follow STOP, withdrawal or host revocation.
        // Retire the previous binding first, preserving the replay fence.
        requireValid(prior.committed&&issuedAt>prior.issuedAt)
        await cancelScope({scope,through:prior.issuedAt,erase:true,operationId})
        return redeemGuest({invitation,scope,senderHash,operationId,issuedAt})
      }
      requireValid(prior.eventId===eventId)
      requireValid(issuedAt===prior.issuedAt)
    }else{
      index.active={eventId,grantId:fresh(),actor,operation,issuedAt,expiresAt:data.expires}
      await save(path,index,entry.tag)
    }
    const id=index.active.grantId
    data.grants??=[]
    let grant=data.grants.find(g=>g.id===id)
    if(!grant){
      requireValid(!index.active.committed&&data.grants.length<30)
      grant={id,scopePath:path,issuedAt,expiresAt:data.expires}
      if(data.testSender)grant.testOnly=true
      data.grants.push(grant)
      await save(eventId+'/info',data,tag)
    }
    // Conditional saves make interrupted JOIN retryable and concurrent cancellation fail closed.
    const latest=await read(path)
    requireValid(latest.data?.active?.grantId===id&&latest.data.through<issuedAt)
    if(!latest.data.active.committed){
      latest.data.active.committed=true
      await save(path,latest.data,latest.tag)
    }
    return summary(eventId,grant)
  }
  async function cameraLink({eventId,grantId,operationId,expiresAt,chatOnly=false}){
    const state=await lookup({eventId,grantId})
    requireValid(state&&!state.grant.requestId&&Number.isSafeInteger(expiresAt))
    const {data,tag,grant}=state
    const op=sign('camera',opaque(operationId))
    // A repeated JOIN can reuse the current window without extending it.
    if(chatOnly&&grant.camera?.until>now())
      return {expiresAt:grant.camera.until,testOnly:!!grant.testOnly}
    if(grant.camera?.op!==op){
      const until=Math.min(now()+10*minute,expiresAt,grant.expiresAt)
      requireValid(until>now()&&(!grant.camera||grant.camera.until<=now()))
      grant.camera={op,until}
      if(!chatOnly)grant.camera.hash=hash(sign('link',eventId,grantId,op))
      await save(eventId+'/info',data,tag)
    }
    requireValid(grant.camera.until>now())
    if(chatOnly)return {expiresAt:grant.camera.until,testOnly:!!grant.testOnly}
    requireValid(grant.camera.hash)
    return {url:link(eventId,sign('link',eventId,grantId,op)),expiresAt:grant.camera.until,...(grant.testOnly?{testOnly:true}:{})}
  }
  async function capture({eventId,grantId,operationId,packet,label}){
    const state=await lookup({eventId,grantId})
    requireValid(state)
    const {data,grant,tag}=state
    const op=sign('direct',opaque(operationId))
    if(grant.requestId){
      requireValid(grant.directOp===op)
      return {submitted:true}
    }
    requireValid(data.keys?.pub&&grant.camera?.until>now()&&data.requests.length<30)
    if(!packet)return {pub:data.keys.pub}
    requireValid(typeof label==='string'&&label.trim().length>0&&label.length<=60)
    const id=fresh(),ref=fresh()
    const request={id,ref,label,photos:[],hash:hash(fresh()),until:0,grantId,viaMessage:true,albumSearch:true,
      searchUntil:Math.min(data.expires,now()+60*minute)}
    grant.requestId=id
    grant.directOp=op
    delete grant.camera
    data.requests.push(request)
    await save(eventId+'/'+ref,packet)
    try{await save(eventId+'/info',data,tag)}
    catch(err){
      const current=await lookup({eventId,grantId})
      if(current?.grant.requestId!==id){
        await store.remove([eventId+'/'+ref])
        throw err
      }
    }
    return {submitted:true}
  }
  // Release-specific URLs let Linq fetch just the approved JPEGs. A new
  // selection, STOP, withdrawal or expiry invalidates every outstanding URL.
  const mediaPath=(eventId,grantId,approvalId,photo)=>[eventId,grantId,approvalId,photo,
    sign('media',eventId,grantId,approvalId,photo)].join('.')
  async function media(value){
    requireValid(typeof value==='string'&&value.length===244)
    const [eventId,grantId,approvalId,photo]=value.split('.')
    requireValid([eventId,grantId,approvalId,photo].every(hex)&&value===mediaPath(eventId,grantId,approvalId,photo))
    const state=await lookup({eventId,grantId})
    const item=state?.data.requests.find(r=>r.grantId===grantId)
    requireValid(item?.viaMessage&&item.release?.id===approvalId&&item.until>now()&&
      item.release.approvedAt+10*minute>now()&&item.photos.includes(photo))
    const file=await store.read(eventId+'/'+photo)
    requireValid(file)
    return file.data
  }
  async function getApproval({eventId,grantId,approvalId,offset=0,limit=legacyPageSize}){
    requireValid([legacyPageSize,maxUrlPhotos].includes(limit)&&Number.isSafeInteger(offset)&&offset>=0&&offset%limit===0)
    const state=await lookup({eventId,grantId})
    const r=state?.data.requests.find(r=>r.grantId===grantId)
    if(!r?.release||r.release.id!==approvalId||r.until<=now())return null
    const noMatch=r.viaMessage&&r.automatic&&r.noMatch===true&&!r.photos.length
    if(!r.photos.length&&!noMatch)return null
    const media=r.viaMessage&&r.release.approvedAt+10*minute>now()
      ?r.photos.slice(offset,offset+limit).map(id=>origin+'/api/event?photo='+mediaPath(eventId,grantId,approvalId,id)):[]
    return {...(media.length?{media}:{}),...(r.automatic?{automatic:true}:{}),...(noMatch?{noMatch:true}:{}),
      eventId,grantId,approvalId,approved:true,hostVerified:!r.automatic,approvedAt:r.release.approvedAt,
      url:link(eventId,r.release.secret),count:r.photos.length,expiresAt:r.until}
  }
  async function cancelScope({scope,through,erase,operationId,target}){
    opaque(operationId)
    requireValid(Number.isSafeInteger(through)&&through>0&&through<=now()+5*minute&&typeof erase==='boolean')
    const path=scopePath(scope)
    const entry=await read(path)
    const index=entry.data||{through:0}
    const active=index.active
    if(active && (active.issuedAt>through || (target &&
      (target.eventId!==active.eventId||target.grantId!==active.grantId))))
      return {revoked:false,erased:false}
    index.through=Math.max(through,index.through)
    await save(path,index,entry.tag)
    // On retry the binding may already be gone. Check the original target
    // directly: lookup() also returns null for a STOP with a retained request.
    if(!active&&!target)return {revoked:true,erased:erase}
    const {eventId,grantId}=active||target
    const {data,tag}=await load(eventId)
    const grant=data?.grants?.find(g=>g.id===grantId)
    const r=data?.requests.find(r=>r.grantId===grantId)
    if(grant||r){
      if(grant){
        requireValid(grant.scopePath===path&&grant.issuedAt<=through)
        delete grant.camera
      }
      if(r?.ref){
        // Retain the cleanup pointer across a failed delete. Retrying is safe.
        await store.remove([eventId+'/'+r.ref])
        if(await store.read(eventId+'/'+r.ref))throw new Error('deletion_pending')
        delete r.ref
        delete r.searchUntil
      }
      if(erase){
        data.grants=(data.grants||[]).filter(g=>g.id!==grantId)
        data.requests=data.requests.filter(item=>item.grantId!==grantId)
      }
      await save(eventId+'/info',data,tag)
    }
    if(erase){
      const {data:after}=await load(eventId)
      if(after?.grants?.some(g=>g.id===grantId)||after?.requests.some(item=>item.grantId===grantId))
        throw new Error('deletion_pending')
      const latest=await read(path)
      if(latest.data?.active?.grantId===grantId){
        delete latest.data.active
        await save(path,latest.data,latest.tag)
      }
    }
    return {revoked:true,erased:erase}
  }
  return {redeemGuest,getGrant,cameraLink,getApproval,cancelScope,capture,media}
}
