import {createHostKeys} from '../web/private-search.js'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import handler from '../api/event.js'
import {store} from '../lib/event-store.js'
import {createDeploymentRuntime} from '../lib/linq/deployment.js'

test('only an authorised host invite and its guest page offer the configured test number',async t=>{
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
  delete process.env.LINQ_TEST_SENDER_HASH
  assert.equal((await invoke({...host,action:'invite'})).line,undefined)
})
