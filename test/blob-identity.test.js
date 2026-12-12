import test from 'node:test'
import assert from 'node:assert/strict'
import {createEventStore} from '../lib/event-store.js'
import {encryptedStore} from '../lib/linq/store.js'
import {readMessage} from '../lib/linq/inbox.js'

test('conditional updates request strong Blob tags for large albums, inbox and session state',async()=>{
  let gets=0
  const storage={get:async(path,opts)=>{
    assert.equal(new Headers(opts.headers).get('accept-encoding'),'identity')
    gets++
    return null
  }}
  assert.equal(await createEventStore(storage).read('test/info'),null)
  assert.equal(await encryptedStore(Buffer.alloc(32),{storage}).read('operation/'+'1'.repeat(64)),null)
  await assert.rejects(readMessage('delivery',storage),/inbox_unavailable/)
  assert.equal(gets,3)
})
