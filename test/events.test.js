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
