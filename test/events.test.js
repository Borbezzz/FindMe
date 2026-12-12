import {createHostKeys,seal,openSearch} from '../web/private-search.js'
const query=Float32Array.from({length:128},(_,i)=>i/500)
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {events} from '../lib/events.js'

function fixture(){
  const files=new Map()
  let current=10
  const call=events({
    async read(p){return files.get(p)},
    async write(p,b,t){
      if(t!==files.get(p)?.tag)throw Error('conflict')
      files.set(p,{data:Buffer.from(b),tag:(t||0)+1})
    },
    async remove(paths){for(const p of paths)files.delete(p)}
  },'test-code',()=>current)
  return {files,call,tick(hours){current+=hours*3600000}}
}
const create={action:'create',code:'test-code',name:'Night'}
const upload={action:'upload',consent:true,jpeg:Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(22),Buffer.from([255,217])]).toString('base64')}
test('only host can review and share. Gallery sees selected files only',async()=>{
  const {call,files}=fixture()
  await assert.rejects(call({...create,code:'bad'}),{status:403})
  const h=await call(create)
  assert.equal((await call({...h,action:'view'})).contributor,undefined)
  await assert.rejects(call({...h,action:'invite'}),{status:400})
  const u=await call({...h,action:'invite',keys:await createHostKeys(h)})
  await assert.rejects(call({...u,...upload}),{status:404})
  await assert.rejects(call({...h,...upload,consent:false}))
  await call({...h,...upload})
  await call({...h,...upload})
  const {photos}=await call({...h,action:'view'})
  assert.equal(photos.length,2)
  assert.deepEqual((await call({...u,action:'view'})).photos,[])
  await assert.rejects(call({...u,action:'photo',id:photos[0]}))
  await assert.rejects(call({...u,action:'share',photos}))
  const g=await call({...h,action:'share',photos:photos.slice(0,1)})
  assert.deepEqual((await call({...g,action:'view'})).photos,[photos[0]])
  assert(Buffer.isBuffer(await call({...g,action:'photo',id:photos[0]})))
  await assert.rejects(call({...g,action:'photo',id:photos[1]}))
  await assert.rejects(call({...g,...upload}))
  await assert.rejects(call({...g,action:'delete'}))
  await call({...h,action:'revoke'})
  for(const key of [u,g])await assert.rejects(call({...key,action:'view'}))
  await call({...h,action:'delete'})
  assert.equal(files.size,0)
})
test('different events and elapsed time invalidate grants',async()=>{
  const {call,tick}=fixture()
  const a=await call(create),b=await call(create)
  await call({...a,...upload})
  const {photos}=await call({...a,action:'view'})
  await assert.rejects(call({...b,secret:a.secret,action:'view'}))
  await assert.rejects(call({...b,action:'share',photos}))
  const g=await call({...a,action:'share',photos})
  tick(1)
  await assert.rejects(call({...g,action:'view'}))
  await call({...a,action:'view'})
  tick(23)
  await assert.rejects(call({...a,action:'view'}))
})
test('concurrent uploads cannot drop files silently',async()=>{
  const {call,files}=fixture(),h=await call(create)
  const r=await Promise.allSettled([call({...h,...upload}),call({...h,...upload})])
  assert.equal(r.filter(x=>x.status==='fulfilled').length,1)
  assert.equal(files.size,2)
})
test('the guest gets only reviewed photos, and approval erases the sealed search',async()=>{
  const {call,files,tick}=fixture()
  const host=await call(create)
  const invite=await call({...host,action:'invite',keys:await createHostKeys(host)})
  const {pub}=await call({...invite,action:'view'})
  await call({...host,...upload})
  await call({...host,...upload})
  const request={...invite,action:'request',label:'Guest A',search:await seal(host.event,pub,[query])}
  await assert.rejects(call(request))
  await assert.rejects(call({...request,consent:true,jpeg:upload.jpeg}))
  await assert.rejects(call({...request,consent:true,search:{...request.search,box:'bad'}}))
  const a=await call({...request,consent:true})
  await assert.rejects(call({...invite,action:'request',label:'Guest B',consent:true}),{status:400})
  const b=await call({...request,label:'Guest B',consent:true,search:await seal(host.event,pub,[query])})
  await assert.rejects(call({...b,...upload}),{status:404})
  const {requests,photos}=await call({...host,action:'view'})
  assert.equal(requests.length,2)
  const id=requests[0].id
  for(const who of [a,b,invite]){
    assert.deepEqual((await call({...who,action:'view'})).photos,[])
    await assert.rejects(call({...who,action:'search',id}))
    await assert.rejects(call({...who,action:'approve',id,photos,verified:true}))
  }
  const {keys,search}=await call({...host,action:'search',id})
  assert.deepEqual(await openSearch(host,keys,search),[query])
  await assert.rejects(openSearch(a,keys,search))
  await assert.rejects(openSearch({...host,event:'elsewhere'},keys,search))
  assert.equal(files.size,5)
  const approve={...host,action:'approve',id,photos:[photos[1]]}
  await assert.rejects(call(approve))
  await call({...approve,verified:true})
  assert.equal(files.size,4)
  await assert.rejects(call({...host,action:'search',id}))
  assert.deepEqual((await call({...a,action:'view'})).photos,[photos[1]])
  await assert.rejects(call({...b,action:'photo',id:photos[1]}))
  await assert.rejects(call({...a,action:'photo',id:photos[0]}))
  tick(1)
  await assert.rejects(call({...a,action:'photo',id:photos[1]}))
  await call({...a,action:'withdraw'})
  await assert.rejects(call({...a,action:'view'}))
  await call({...host,action:'revoke'})
  await assert.rejects(call({...b,action:'view'}))
  await assert.rejects(call({...invite,action:'view'}))
})
test('removal, dismissal and withdrawal erase corresponding media',async()=>{
  const {call,files}=fixture()
  const h=await call(create),i=await call({...h,action:'invite',keys:await createHostKeys(h)})
  await call({...h,...upload})
  const {photos}=await call({...h,action:'view'})
  const gallery=await call({...h,action:'share',photos})
  await call({...h,action:'invite',keys:await createHostKeys(h)})
  const search=await seal(h.event,(await call({...i,action:'view'})).pub,[query])
  const submit=()=>call({...i,consent:true,search,action:'request',label:'Test'})
  const a=await submit()
  await call({...a,action:'withdraw'})
  assert.equal(files.size,2)
  await submit()
  const {requests}=await call({...h,action:'view'})
  await call({...h,action:'dismiss',id:requests[0].id})
  await call({...h,action:'remove',photos})
  assert.equal(files.size,1)
  assert.deepEqual((await call({...gallery,action:'view'})).photos,[])
  await submit()
  await call({...h,action:'delete'})
  assert.equal(files.size,0)
})
test('only the encrypted search can be retrieved for one hour, including after a key retry',async()=>{
  const {call,tick,files}=fixture()
  const host=await call(create)
  const invite=await call({...host,action:'invite',keys:await createHostKeys(host)})
  const {pub}=await call({...invite,action:'view'})
  const search=await seal(host.event,pub,[query,query])
  await call({...host,action:'invite',keys:await createHostKeys(host)})
  assert.equal((await call({...invite,action:'view'})).pub,pub)
  await call({...invite,action:'request',label:'A',consent:true,search})
  const {requests:[r]}=await call({...host,action:'view'})
  assert.equal(r.search,true)
  const action={...host,action:'search',id:r.id}
  const {keys}=await call(action)
  assert.deepEqual(await openSearch(host,keys,search),[query,query])
  const damaged=Buffer.from(search.box,'base64')
  damaged[0]^=1
  await assert.rejects(openSearch(host,keys,{...search,box:damaged.toString('base64')}))
  tick(1)
  await assert.rejects(call(action))
  assert.equal((await call({...host,action:'view'})).requests[0].expired,true)
  await call({...host,action:'revoke'})
  assert.equal(files.size,1)
  await assert.rejects(call({...invite,action:'view'}))
})

// Adapted from Shelled Cloud's FindMe Gallery Privacy Tests, using our existing store fixture.
test('revoking a shared gallery blocks the original photo request and preserves host access',async()=>{
  const {call}=fixture()
  const host=await call(create)
  await call({...host,...upload})
  const [id]=(await call({...host,action:'view'})).photos
  const shared=await call({...host,action:'share',photos:[id]})
  const read={action:'photo',event:shared.event,secret:shared.secret,id}
  const before=await call(read)
  assert.deepEqual(before,Buffer.from(upload.jpeg,'base64'))
  await call({...host,action:'revoke'})
  await assert.rejects(call(read),{status:404})
  assert.deepEqual(await call({...host,action:'photo',id}),before)
})

test('only the host can spend up to three grouping checks on the current album',async()=>{
  const {files,call}=fixture()
  const host=await call(create)
  await call({...host,...upload})
  await call({...host,...upload})
  const {photos,contributor}=await call({...host,action:'view'})
  let runs=0
  const run=events({async read(p){return files.get(p)},async write(p,b){files.set(p,{data:Buffer.from(b),tag:1})}},
    'test-code',()=>10,{group:async scores=>{runs++;assert.deepEqual(Object.keys(scores),['contrast','differences']);return [[0,1]]}})
  const job={...host,action:'group',photos,scores:{contrast:[10,1],differences:[2],secret:'ignore'}}
  await assert.rejects(run({...job,secret:contributor}),{status:404})
  await assert.rejects(run({...job,photos:[...photos].reverse()}),{status:409})
  await assert.rejects(run({...job,scores:{}}),{status:400})
  for(let i=2;i>=0;i--)assert.deepEqual(await run(job),{groups:[[0,1]],remaining:i})
  await assert.rejects(run(job),{status:429})
  assert.equal(runs,3)
})

test('legacy contributor links cannot upload to an existing album',async()=>{
  const {call,files}=fixture(), host=await call(create)
  const entry=files.get(host.event+'/info'), album=JSON.parse(entry.data)
  album.contributor='f'.repeat(48)
  entry.data=Buffer.from(JSON.stringify(album))
  const link={event:host.event,secret:album.contributor}
  await assert.rejects(call({...link,action:'view'}),{status:404})
  await assert.rejects(call({...link,...upload}),{status:404})
  assert.deepEqual((await call({...host,action:'view'})).photos,[])
})
