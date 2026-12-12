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
  const u={...h,secret:(await call({...h,action:'view'})).contributor}
  await assert.rejects(call({...u,...upload,consent:false}))
  await call({...u,...upload})
  await call({...u,...upload})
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
test('the guest gets only reviewed photos, and approval erases the selfie',async()=>{
  const {call,files,tick}=fixture()
  const host=await call(create)
  const invite=await call({...host,action:'invite'})
  await call({...host,...upload})
  await call({...host,...upload})
  const request={...invite,action:'request',label:'Guest A',jpeg:upload.jpeg}
  await assert.rejects(call(request))
  const a=await call({...request,consent:true})
  const b=await call({...invite,action:'request',label:'Guest B'})
  const {requests,photos}=await call({...host,action:'view'})
  assert.equal(requests.length,2)
  const id=requests[0].id
  for(const who of [a,b,invite]){
    assert.deepEqual((await call({...who,action:'view'})).photos,[])
    await assert.rejects(call({...who,action:'reference',id}))
    await assert.rejects(call({...who,action:'approve',id,photos,verified:true}))
  }
  assert(Buffer.isBuffer(await call({...host,action:'reference',id})))
  const approve={...host,action:'approve',id,photos:[photos[1]]}
  await assert.rejects(call(approve))
  await call({...approve,verified:true})
  assert.equal(files.size,3)
  await assert.rejects(call({...host,action:'reference',id}))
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
  const h=await call(create),i=await call({...h,action:'invite'})
  await call({...h,...upload})
  const {photos}=await call({...h,action:'view'})
  const gallery=await call({...h,action:'share',photos})
  const submit=()=>call({...i,...upload,action:'request',label:'Test'})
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
