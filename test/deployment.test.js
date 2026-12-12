import {createHostKeys} from '../web/private-search.js'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import handler from '../api/event.js'
import {store} from '../lib/event-store.js'
import {createDeploymentRuntime} from '../lib/linq/deployment.js'

test('production guests can text the sandbox line, while previews require the test phone',async t=>{
  const files=new Map()
  t.mock.method(store,'read',async path=>files.get(path))
  t.mock.method(store,'write',async (path,data)=>files.set(path,{data:Buffer.from(data),tag:'1'}))
  const before=process.env
  process.env={VERCEL_ENV:'production',FINDME_PRIVATE_ORIGIN:'https://findme-shipmas.vercel.app',
    LINQ_MODE:'sandbox',LINQ_NUMBER:'+12025550111',LINQ_TEST_SENDER_HASH:'1'.repeat(64),
    LINQ_INGRESS_ENABLED:'true',LINQ_CONSUMER_ENABLED:'true',BLOB_STORE_ID:'test',
    LINQ_INBOX_KEY:Buffer.alloc(32,1).toString('base64'),LINQ_BRIDGE_KEY:Buffer.alloc(32,2).toString('base64'),
    LINQ_API_V3_API_KEY:'fake',FINDME_HOST_CODE:'test'}
  t.after(()=>{process.env=before})
  assert.ok(createDeploymentRuntime())
  const invoke=body=>handler({method:'POST',headers:{'content-type':'application/json'},body},
    {setHeader(){},status(code){assert.fail('HTTP '+code)},json(value){return value}})
  const host=await invoke({action:'create',name:'test',code:'test'})
  assert.equal(host.line,undefined)
  const guest=await invoke({...host,action:'invite',keys:await createHostKeys(host)})
  assert.equal(guest.line,process.env.LINQ_NUMBER)
  assert.equal(guest.sandbox,true)
  const view=await invoke({event:guest.event,secret:guest.secret,action:'view'})
  assert.equal(view.line,guest.line)
  assert.equal(view.testPhoneOnly,false)
  assert.equal((await invoke({...host,action:'view'})).testPhoneOnly,false)
  delete process.env.LINQ_TEST_SENDER_HASH
  assert.equal((await invoke({...host,action:'invite'})).line,guest.line)
  process.env.VERCEL_ENV='preview'
  assert.equal((await invoke({...host,action:'invite'})).line,undefined)
  process.env.LINQ_TEST_SENDER_HASH='1'.repeat(64)
  assert.equal((await invoke({...host,action:'invite'})).testPhoneOnly,true)
  process.env.LINQ_MODE='live'
  assert.equal((await invoke({...host,action:'invite'})).line,undefined)
})

test('name-only creation is limited and never grants access to an earlier event',async t=>{
  const files=new Map()
  t.mock.method(store,'read',async p=>files.get(p))
  t.mock.method(store,'write',async (p,data)=>files.set(p,{data:Buffer.from(data),tag:'1'}))
  const before=process.env
  const origin='https://findme-shipmas.vercel.app'
  process.env={VERCEL_ENV:'production',FINDME_PRIVATE_ORIGIN:origin,FINDME_HOST_CODE:'admin',BLOB_STORE_ID:'test'}
  t.after(()=>{process.env=before})
  const invoke=(body,site=origin)=>handler({method:'POST',headers:{'content-type':'application/json',origin:site,'x-forwarded-for':'192.0.2.1'},body},
    {setHeader(){},status(code){this.code=code;return this},json(value){return this.code||value}})
  const create={action:'create',name:'Studio'}
  assert.equal(await invoke(create,'https://elsewhere.invalid'),403)
  const a=await invoke(create),b=await invoke(create)
  assert.notEqual(a.secret,b.secret)
  assert.equal((await invoke({...a,action:'reopen'})).role,'host')
  assert.equal(await invoke({...a,action:'reopen',secret:b.secret}),404)
  for(let i=2;i<10;i++)assert.ok((await invoke(create)).event)
  assert.equal(await invoke(create),429)
})
