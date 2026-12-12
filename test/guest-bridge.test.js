import {test} from 'node:test'
import assert from 'node:assert/strict'
import {guestBridge} from '../lib/guest-bridge.js'
import {events} from '../lib/events.js'
import {createHostKeys,seal} from '../web/private-search.js'
const origin='https://example.test'
const parse=url=>Object.fromEntries(new URLSearchParams(new URL(url).hash.slice(1)))
const scope='verified-chat-hash'
async function setup(){
  const files=new Map(),notifications=[],revocations=[]
  let clock=100000000
  const now=()=>clock
  const store={
    read:p=>files.get(p),
    write(p,data,tag){
      if(files.get(p)?.tag!==tag)throw new Error('conflict')
      files.set(p,{data:Buffer.from(data),tag:(tag||0)+1})
    },
    remove:paths=>paths.forEach(p=>files.delete(p))
  }
  const bridge=guestBridge({store,origin,now,signingKey:Buffer.alloc(32,4)})
  const call=events(store,'test',now,{
    notifyApproved:x=>{notifications.push(x);return 'queued'},
    revoke:x=>{revocations.push(x);return 'queued'}
  })
  const h=await call({action:'create',code:'test',name:'test'})
  const invite=await call({...h,action:'invite',keys:await createHostKeys(h)})
  const join={invitation:origin+'/event.html#'+new URLSearchParams(invite),scope,senderHash:'sender-hash',issuedAt:now(),operationId:'join1'}
  const jpeg=Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(22),Buffer.from([255,217])]).toString('base64')
  await call({...h,action:'upload',jpeg,consent:true})
  const {photos}=await call({...h,action:'view'})
  return {bridge,call,h,join,photos,files,notifications,revocations,now,advance:ms=>clock+=ms,jpeg}
}
test('JOIN is bound to sender, rejects foreign links and consumes a camera invitation once',async()=>{
  const {bridge:b,call,h,join,photos,notifications,revocations,now,jpeg}=await setup()
  await assert.rejects(b.redeemGuest({...join,invitation:join.invitation.replace('example','foreign')}))
  const g=await b.redeemGuest(join)
  assert.deepEqual(await b.redeemGuest(join),g)
  await assert.rejects(b.redeemGuest({...join,senderHash:'stranger'}))
  const opts={...g,operationId:'camera'}
  const camera=await b.cameraLink(opts)
  assert.deepEqual(await b.cameraLink(opts),camera)
  assert.equal(camera.expiresAt,now()+600000)
  const invite=parse(camera.url)
  assert.equal((await call({...invite,action:'view'})).role,'invite')
  await assert.rejects(call({...invite,action:'request',label:'Guest'}),{status:400})
  const {pub}=await call({...invite,action:'view'})
  const search=await seal(h.event,pub,[Array(128).fill(.02)])
  const guest=await call({...invite,action:'request',label:'Guest',consent:true,search})
  await assert.rejects(call({...invite,action:'request',label:'Repeat'}))
  await assert.rejects(b.cameraLink(opts))
  const {requests:[r]}=await call({...h,action:'view'})
  const approval={...h,action:'approve',id:r.id,photos,verified:true}
  await assert.rejects(call({...approval,verified:false}))
  assert.equal(notifications.length,0)
  await call(approval)
  assert.equal(notifications[0].late,false)
  const details=await b.getApproval(notifications[0])
  assert.equal(details.count,1)
  assert.equal(details.hostVerified,true)
  const link=parse(details.url)
  assert.deepEqual((await call({...link,action:'view'})).photos,photos)
  await call(approval)
  assert.equal(notifications.length,1)
  assert.deepEqual(await b.getApproval(notifications[0]),details)
  const second=Buffer.from(jpeg,'base64')
  second[3]=1
  await call({...h,action:'upload',jpeg:second.toString('base64'),consent:true})
  await call({...approval,photos:(await call({...h,action:'view'})).photos})
  assert.equal(notifications[1].late,true)
  assert.equal(await b.getApproval(notifications[0]),null)
  await assert.rejects(call({...link,action:'view'}))
  await call({...guest,action:'withdraw'})
  assert.equal(await b.getApproval(notifications[1]),null)
  assert.equal(await b.getGrant(g),null)
  assert.equal(revocations[0].grantId,g.grantId)
  await assert.rejects(b.redeemGuest(join))
})
test('an expired camera link needs a new selfie link and photo removal revokes approval',async()=>{
  const {bridge:b,call,h,join,photos,notifications,advance}=await setup()
  const g=await b.redeemGuest(join)
  const camera=await b.cameraLink({...g,operationId:'camera'})
  advance(600001)
  await assert.rejects(call({...parse(camera.url),action:'view'}))
  const next=parse((await b.cameraLink({...g,operationId:'second-camera'})).url)
  const {pub}=await call({...next,action:'view'})
  const search=await seal(h.event,pub,[Array(128).fill(.02)])
  await call({...next,action:'request',label:'Guest',consent:true,search})
  const {requests:[request]}=await call({...h,action:'view'})
  await call({...h,action:'approve',photos,id:request.id,verified:true})
  assert.equal((await b.getApproval(notifications[0])).count,1)
  await call({...h,action:'remove',photos})
  assert.equal(await b.getApproval(notifications[0]),null)
  await call({...h,action:'revoke'})
  assert.equal(await b.getGrant(g),null)
})
test('STOP and DELETE fence stale operations, erase encrypted searches and invalidate guest access',async()=>{
  const {bridge:b,call,h,join,files,now}=await setup()
  const g=await b.redeemGuest(join)
  const invite=parse((await b.cameraLink({...g,operationId:'camera'})).url)
  const {pub}=await call({...invite,action:'view'})
  const search=await seal(h.event,pub,[Array(128).fill(.02)])
  const guest=await call({...invite,action:'request',label:'Guest',search,consent:true})
  const before=files.size
  const cancel={scope,through:now(),erase:false,operationId:'stop'}
  await b.cancelScope(cancel)
  assert.equal(files.size,before-1)
  assert.equal(await b.getGrant(g),null)
  await assert.rejects(call({...guest,action:'view'}))
  await assert.rejects(b.redeemGuest(join))
  for(let i=0;i<2;i++)assert.deepEqual(await b.cancelScope({...cancel,erase:true,operationId:'delete'}),{revoked:true,erased:true})
  assert.deepEqual((await call({...h,action:'view'})).requests,[])
  await assert.rejects(b.redeemGuest(join))
})
test('a new JOIN after STOP does not revive an old camera link or accept a delayed cancellation',async()=>{
  const {bridge:b,join,call,advance,now}=await setup()
  const g=await b.redeemGuest(join)
  const camera=await b.cameraLink({...g,operationId:'camera'})
  const stop={scope,through:now(),erase:false,operationId:'stop1'}
  await b.cancelScope(stop)
  advance(1000)
  const next=await b.redeemGuest({...join,issuedAt:now(),operationId:'join2'})
  assert.notEqual(next.grantId,g.grantId)
  await b.cancelScope(stop)
  assert.deepEqual(await b.cancelScope({...stop,erase:true,operationId:'delete1'}),{revoked:false,erased:false})
  assert.deepEqual(await b.getGrant(next),next)
  await assert.rejects(call({...parse(camera.url),action:'view'}))
  await assert.rejects(b.redeemGuest(join))
})

test('chat-only JOIN opens a short capture window without a browser credential',async()=>{
  const {bridge,join,files,h,now}=await setup()
  const grant=await bridge.redeemGuest(join)
  const args={...grant,operationId:'chat-window',chatOnly:true}
  const window=await bridge.cameraLink(args)
  assert.equal(window.url,undefined)
  assert.equal(window.expiresAt,now()+600000)
  assert.equal(JSON.parse(files.get(h.event+'/info').data).grants[0].camera.hash,undefined)
  await assert.rejects(bridge.cameraLink({...args,chatOnly:false}))
  assert.ok((await bridge.capture({...grant,operationId:'direct'})).pub)
})
