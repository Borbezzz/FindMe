import test from 'node:test'
import assert from 'node:assert/strict'
import {createHmac, randomBytes} from 'node:crypto'
import {Readable} from 'node:stream'
import {createLinqHandler, config} from '../api/linq.js'
import {decodeKey, MAX_BODY_BYTES, parseInbound, RETENTION_MS, verifyWebhook} from '../lib/linq/webhook.js'
import {enqueueMessage, openMessage, sealMessage} from '../lib/linq/inbox.js'

// Synthetic messages and ephemeral keys only; no captured provider payloads.
const clock = Date.parse('2026-12-12T12:00:00Z')
const signingKey = randomBytes(32)
const inboxKey = randomBytes(32)
const env = {LINQ_INGRESS_ENABLED: 'true', BLOB_STORE_ID: 'synthetic-store',
  LINQ_WEBHOOK_SECRET: `whsec_${signingKey.toString('base64')}`, LINQ_INBOX_KEY: inboxKey.toString('base64')}
function fixture() {
  return {api_version: 'v3', webhook_version: '2026-02-03', event_id: 'synthetic-event',
    event_type: 'message.received', created_at: new Date(clock).toISOString(),
    data: {id: 'synthetic-message', direction: 'inbound', chat: {id: 'synthetic-chat', is_group: false},
      sender_handle: {handle: 'guest@example.invalid', is_me: false}, parts: [{type: 'text', value: 'JOIN synthetic-invite'}]}}
}
function headers(raw, id = 'synthetic-event', timestamp = String(clock / 1000)) {
  const signature = createHmac('sha256', signingKey).update(`${id}.${timestamp}.`).update(raw).digest('base64')
  return {'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': timestamp,
    'webhook-signature': `v1,${signature}`}
}
async function invoke(handler, raw = Buffer.from(JSON.stringify(fixture())), overrides = {}) {
  const req = Readable.from([raw.subarray(0, 9), raw.subarray(9)])
  req.method = overrides.method || 'POST'
  req.headers = {...headers(raw), ...overrides.headers}
  // A deliberately different parsed body proves the handler only uses the stream.
  req.body = {untrusted: true}
  const res = {headers: {}, setHeader(k, v) {this.headers[k] = v},
    status(code) {this.statusCode = code; return this}, json(body) {this.body = body; return this}}
  await handler(req, res)
  return res
}
function memoryStorage() {
  const records = new Map()
  let writes = 0
  return {records, get writes() {return writes},
    async put(path, value, options) {
      assert.equal(options.access, 'private')
      assert.equal(options.addRandomSuffix, false)
      assert.equal(options.allowOverwrite, false)
      assert.equal(options.ttlDays, 1)
      assert.ok(options.abortSignal instanceof AbortSignal)
      if (records.has(path)) throw new Error('synthetic write conflict')
      records.set(path, value)
      writes++
    },
    async get(path, options) {
      assert.equal(options.access, 'private')
      assert.equal(options.useCache, false)
      return records.has(path) ? {statusCode: 200, stream: new Response(records.get(path)).body} : null
    }}
}
const handlerWith = storage => createLinqHandler({env, now: () => clock,
  enqueue: (message, key, now) => enqueueMessage(message, key, now, storage)})
const message = () => parseInbound(Buffer.from(JSON.stringify(fixture())), 'synthetic-event', clock)

test('verifies original bytes, including whitespace and UTF-8; rejects modified bodies', () => {
  const raw = Buffer.from(' {"text": "hello 👋"}\n')
  assert.equal(verifyWebhook(raw, headers(raw), signingKey, clock), 'synthetic-event')
  assert.throws(() => verifyWebhook(Buffer.from(JSON.stringify(JSON.parse(raw))), headers(raw), signingKey, clock), /invalid_signature/)
  assert.throws(() => verifyWebhook(raw, headers(raw), randomBytes(32), clock), /invalid_signature/)
})

test('rejects missing, malformed, duplicate, old and future signature headers', () => {
  const raw = Buffer.from('{}')
  const valid = headers(raw)
  for (const patch of [
    {'webhook-id': undefined}, {'webhook-id': ['a', 'b']}, {'webhook-timestamp': ['1', '2']},
    {'webhook-signature': undefined}, {'webhook-signature': ['v1,abc']},
    {'webhook-signature': 'v1,abc'}, {'webhook-signature': 'v2,abc'}, {'webhook-timestamp': 'NaN'},
    headers(raw, 'synthetic-event', String(clock / 1000 - 301)),
    headers(raw, 'synthetic-event', String(clock / 1000 + 301))
  ]) assert.throws(() => verifyWebhook(raw, {...valid, ...patch}, signingKey, clock), /invalid_signature/)
  assert.equal(verifyWebhook(raw, {...valid, 'webhook-signature': `v1,${randomBytes(32).toString('base64')} ${valid['webhook-signature']}`}, signingKey, clock), 'synthetic-event')
})

test('verifies before JSON parsing or persistence and returns only coarse errors', async () => {
  let calls = 0
  const handler = createLinqHandler({env, now: () => clock, enqueue: async () => {calls++}})
  const invalidJson = Buffer.from('{')
  assert.equal((await invoke(handler, invalidJson, {headers: {'webhook-signature': 'bad'}})).statusCode, 401)
  assert.equal((await invoke(handler, invalidJson)).statusCode, 400)
  const event = fixture()
  event.event_id = 'different-event'
  assert.equal((await invoke(handler, Buffer.from(JSON.stringify(event)))).statusCode, 400)
  const brokenUtf8 = Buffer.from([0xff])
  assert.equal((await invoke(handler, brokenUtf8)).statusCode, 400)
  assert.equal(calls, 0)
})

test('fails closed for disabled intake, missing storage and malformed secrets', async () => {
  for (const patch of [
    {LINQ_INGRESS_ENABLED: undefined}, {BLOB_STORE_ID: undefined},
    {LINQ_WEBHOOK_SECRET: ''}, {LINQ_WEBHOOK_SECRET: 'whsec_!!!!'}, {LINQ_INBOX_KEY: 'short'}
  ]) {
    const handler = createLinqHandler({env: {...env, ...patch}, enqueue: () => assert.fail('must not enqueue')})
    assert.equal((await invoke(handler)).statusCode, 503)
  }
  assert.deepEqual(decodeKey(env.LINQ_WEBHOOK_SECRET, /^whsec_/), signingKey)
  assert.throws(() => decodeKey(`${inboxKey.toString('base64')}!`), /configuration_unavailable/)
  assert.equal(config.api.bodyParser, false)
})

test('bounds raw requests and rejects wrong methods, types and encodings', async () => {
  const handler = handlerWith(memoryStorage())
  const raw = Buffer.from(JSON.stringify(fixture()))
  const get = await invoke(handler, raw, {method: 'GET'})
  assert.equal(get.statusCode, 405)
  assert.equal(get.headers.Allow, 'POST')
  for (const patch of [{'content-type': 'text/plain'}, {'content-encoding': 'gzip'}])
    assert.equal((await invoke(handler, raw, {headers: patch})).statusCode, 415)
  assert.equal((await invoke(handler, raw, {headers: {'content-length': 'oops'}})).statusCode, 400)
  assert.equal((await invoke(handler, raw, {headers: {'content-length': String(MAX_BODY_BYTES + 1)}})).statusCode, 413)
  assert.equal((await invoke(handler, Buffer.alloc(MAX_BODY_BYTES + 1))).statusCode, 413)
})

test('ignores group chats, outbound and unrelated events without persisting them', async () => {
  const storage = memoryStorage()
  const handler = handlerWith(storage)
  for (const change of [e => e.data.chat.is_group = true, e => e.data.direction = 'outbound',
    e => e.event_type = 'message.delivered']) {
    const event = fixture()
    change(event)
    const response = await invoke(handler, Buffer.from(JSON.stringify(event)))
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.body, {status: 'ignored'})
  }
  assert.equal(storage.writes, 0)
})

test('rejects unsupported versions and malformed private-message schemas', async () => {
  const handler = handlerWith(memoryStorage())
  for (const change of [e => e.webhook_version = '2025-01-01', e => delete e.data.chat.is_group,
    e => e.created_at = 'bad', e => e.created_at = new Date(clock + 301000).toISOString(),
    e => e.data.sender_handle.is_me = true, e => e.data.parts = [],
    e => e.data.parts[0].value = 'x'.repeat(8193), e => e.data.id = '../bad']) {
    const event = fixture()
    change(event)
    assert.equal((await invoke(handler, Buffer.from(JSON.stringify(event)))).statusCode, 400)
  }
})

test('concurrent deliveries and retries on a fresh handler create exactly one durable job', async () => {
  const storage = memoryStorage()
  const results = await Promise.all(Array.from({length: 12}, () => invoke(handlerWith(storage))))
  assert.equal(results.filter(r => r.body.status === 'queued').length, 1)
  assert.equal(results.filter(r => r.body.status === 'duplicate').length, 11)
  assert.equal(storage.writes, 1)
  const raw = Buffer.from(JSON.stringify(fixture(), null, 2))
  const freshSignature = headers(raw, 'synthetic-event', String(clock / 1000 + 120))
  const retry = await invoke(handlerWith(storage), raw, {headers: freshSignature})
  assert.equal(retry.statusCode, 200)
  assert.equal(retry.body.status, 'duplicate')
  assert.equal(retry.headers['Cache-Control'], 'private, no-store')
  assert.equal(storage.writes, 1)
})

test('failed storage is retryable, and a lost write response is recovered from durable storage', async () => {
  const storage = memoryStorage()
  const write = storage.put
  storage.put = async () => {throw new Error('provider error with private details')}
  const handler = handlerWith(storage)
  const failure = await invoke(handler)
  assert.equal(failure.statusCode, 503)
  assert.deepEqual(failure.body, {error: 'ingress_unavailable'})
  assert.equal(failure.headers['Retry-After'], '5')
  storage.put = async (...args) => {await write(...args); throw new Error('response lost')}
  assert.equal((await invoke(handler)).body.status, 'duplicate')
  assert.equal(storage.writes, 1)
})

test('does not claim a duplicate when durable storage cannot confirm it', async () => {
  const storage = memoryStorage()
  const handler = handlerWith(storage)
  await invoke(handler)
  const [path, body] = [...storage.records][0]
  const record = JSON.parse(body)
  record.tag = randomBytes(16).toString('base64')
  storage.records.set(path, JSON.stringify(record))
  assert.equal((await invoke(handler)).statusCode, 503)
  storage.get = async () => {throw new Error('read failed')}
  assert.equal((await invoke(handler)).statusCode, 503)
})

test('encrypts private message content, strips sender identity and authenticates metadata', () => {
  const input = message()
  input.parts.push({type: 'media', id: 'synthetic-media', url: 'https://example.invalid/private-image', mimeType: 'image/jpeg', sizeBytes: 123})
  const record = sealMessage(input, inboxKey, clock)
  const stored = JSON.stringify(record)
  for (const privateValue of [input.sender, input.chatId, input.messageId, input.deliveryId,
    input.parts[0].value, input.parts[1].url]) assert.equal(stored.includes(privateValue), false)
  const opened = openMessage(record, inboxKey, clock)
  assert.equal(opened.sender, undefined)
  assert.match(opened.senderHash, /^[a-f0-9]{64}$/)
  assert.deepEqual(opened.parts, input.parts)
  assert.equal(openMessage(sealMessage(input, inboxKey, clock), inboxKey, clock).senderHash, opened.senderHash)
  assert.throws(() => openMessage(record, randomBytes(32), clock), /inbox_unavailable/)
  assert.throws(() => openMessage({...record, jobId: 'changed'}, inboxKey, clock), /inbox_unavailable/)
  assert.throws(() => openMessage({...record, expiresAt: record.expiresAt + 1}, inboxKey, clock), /inbox_unavailable/)
})

test('expiry blocks reads and re-enqueue even if Blob cleanup runs later', async () => {
  const record = sealMessage(message(), inboxKey, clock)
  assert.throws(() => openMessage(record, inboxKey, clock + RETENTION_MS), /inbox_unavailable/)
  const event = fixture()
  event.created_at = new Date(clock - RETENTION_MS).toISOString()
  const storage = memoryStorage()
  const response = await invoke(handlerWith(storage), Buffer.from(JSON.stringify(event)))
  assert.deepEqual(response.body, {status: 'ignored'})
  assert.equal(storage.writes, 0)
})

test('discards attachment metadata without fetching media or interpreting commands', async () => {
  const event = fixture()
  event.data.parts = [{type: 'text', value: 'STOP'}, {type: 'media', id: 'synthetic-media',
    url: 'https://example.invalid/photo', mime_type: 'image/jpeg', size_bytes: 123, filename: 'private-name.jpg'},
    {type: 'location', coordinates: 'private-location'}]
  const storage = memoryStorage()
  assert.equal((await invoke(handlerWith(storage), Buffer.from(JSON.stringify(event)))).body.status, 'queued')
  const opened = openMessage(JSON.parse([...storage.records.values()][0]), inboxKey, clock)
  assert.deepEqual(opened.parts, [{type: 'text', value: 'STOP'}, {type: 'media'}, {type: 'unsupported'}])
})

test('enabled consumer is required and consumer failure retries the durable delivery', async () => {
  const enabled = {...env, LINQ_CONSUMER_ENABLED: 'true'}
  assert.equal((await invoke(createLinqHandler({env: enabled}))).statusCode, 503)
  const storage = memoryStorage()
  let fail = true, count = 0
  const handler = createLinqHandler({env: enabled, now: () => clock,
    enqueue: (m, k, t) => enqueueMessage(m, k, t, storage),
    consumer: {async consume(id) {
      assert.equal(id, 'synthetic-event')
      count++
      if (fail) throw new Error('private provider details')
    }}})
  assert.equal((await invoke(handler)).statusCode, 503)
  fail = false
  assert.equal((await invoke(handler)).body.status, 'duplicate')
  assert.equal(storage.writes, 1)
  assert.equal(count, 2)
})

test('production sandbox accepts individual JOINs from different numbers without counting them',async()=>{
  const settings={...env,VERCEL_ENV:'production',LINQ_MODE:'sandbox',LINQ_CONSUMER_ENABLED:'true',
    LINQ_TEST_SENDER_HASH:createHmac('sha256',inboxKey).update('findme:sender:+12025550100').digest('hex')}
  const storage=memoryStorage(),received=[],counts=[]
  const handler=createLinqHandler({env:settings,now:()=>clock,
    enqueue:(m,k,t)=>enqueueMessage(m,k,t,storage),
    consumer:{async consume(id){received.push(id);return 'sent'}},
    track:async sender=>counts.push(sender)})
  const phones=['+12025550100','+12025550101','+447700900123']
  for(const [index,phone] of phones.entries()){
    const entry=fixture()
    entry.event_id='join-'+index
    entry.data.id='message-'+index
    entry.data.chat.id='chat-'+index
    entry.data.sender_handle.handle=phone
    entry.data.parts[0].value='JOIN '+'1'.repeat(48)+'.'+'2'.repeat(48)
    const raw=Buffer.from(JSON.stringify(entry))
    const response=await invoke(handler,raw,{headers:headers(raw,entry.event_id)})
    assert.deepEqual(response.body,{status:'queued'})
  }
  assert.deepEqual(received,['join-0','join-1','join-2'])
  assert.deepEqual(counts,[])
  assert.equal(storage.writes,3)
})

test('previews allow only the test phone and live counts exclude it', async () => {
  const hash = createHmac('sha256',inboxKey).update('findme:sender:guest@example.invalid').digest('hex')
  const settings = {...env,VERCEL_ENV:'preview',LINQ_MODE:'sandbox',LINQ_CONSUMER_ENABLED:'true'}
  const join = fixture()
  join.data.parts[0].value = 'JOIN '+'1'.repeat(48)+'.'+'2'.repeat(48)
  const raw = Buffer.from(JSON.stringify(join))
  let sends=0, counts=0, outcome='sent'
  const handler = createLinqHandler({env:settings,now:()=>clock,
    enqueue:async()=> 'queued',consumer:{async consume(){sends++;return outcome}},
    track:async()=>{counts++;throw new Error('offline')}})
  assert.equal((await invoke(handler,raw)).body.status,'ignored')
  assert.equal(sends,0)
  settings.LINQ_TEST_SENDER_HASH=hash
  assert.equal((await invoke(handler,raw)).statusCode,200)
  settings.VERCEL_ENV='production'
  settings.LINQ_MODE='live'
  await invoke(handler,raw)
  assert.equal(sends,2)
  assert.equal(counts,0)
  settings.LINQ_TEST_SENDER_HASH='0'.repeat(64)
  outcome='duplicate'
  await invoke(handler,raw)
  outcome='sent'
  await invoke(handler)
  assert.equal(counts,0)
  assert.equal((await invoke(handler,raw)).statusCode,200)
  assert.equal(counts,1)
})

test('Shipmas receives only the keyed person ID after a live interaction', async()=>{
  const {trackShipmasUser}=await import('../lib/linq/shipmas.js')
  const cfg={VERCEL_ENV:'production', LINQ_MODE:'live', MS_INGEST_KEY:' private '}
  const calls=[]
  const send=async(url,options)=>{calls.push([url,options]);throw new Error('offline')}
  await trackShipmasUser('synthetic', {...cfg,LINQ_MODE:'sandbox'}, send)
  await trackShipmasUser('',cfg,send)
  await trackShipmasUser(' synthetic ',cfg,send)
  assert.equal(calls.length,1)
  const [url,opts]=calls[0]
  assert.equal(url,'https://app.merryshipmas.com/api/v1/public/users')
  assert.equal(opts.redirect,'error')
  const id=createHmac('sha256','private').update('findme-35771e:linq:synthetic').digest('hex').slice(0,24)
  assert.deepEqual(JSON.parse(opts.body),{project_id:'findme-35771e',channel:'linq',hashed_person_id:'u_'+id})
})

test('a single signed photo keeps only its attachment ID in encrypted intake',async()=>{
  const event=fixture(),id='2d7e6ac6-d34a-4888-b2d4-b734d68fa50c'
  event.data.parts=[{type:'media',id,url:'https://example.invalid/never-follow-this',
    mime_type:'image/jpeg',size_bytes:400,filename:'private.jpg'}]
  const storage=memoryStorage()
  assert.equal((await invoke(handlerWith(storage),Buffer.from(JSON.stringify(event)))).body.status,'queued')
  const value=[...storage.records.values()][0]
  assert.ok(!String(value).includes(id))
  assert.deepEqual(openMessage(JSON.parse(value),inboxKey,clock).parts,[{type:'media',id}])
})

test('attachment reads reject foreign URLs and oversize streams before processing',async()=>{
  const {attachments}=await import('../lib/linq/attachments.js')
  const id='2d7e6ac6-d34a-4888-b2d4-b734d68fa50c'
  for(const host of ['cdn.linqapp.com.evil.invalid','cdn.linqapp.com']){
    let downloads=0
    const media=attachments({apiKey:'synthetic',fetchImpl:async (url,opts)=>{
      if(opts.method==='GET')return Response.json({id,status:'complete',content_type:'image/jpeg',size_bytes:3,
        download_url:'https://'+host+'/test'})
      downloads++
      return new Response('oversize')
    }})
    await assert.rejects(media.read(id,async()=>{}),/invalid_attachment/)
    assert.equal(downloads,host==='cdn.linqapp.com'?1:0)
  }
})

test('Linq upload status alone does not reject a complete inbound JPEG', async () => {
  const {attachments}=await import('../lib/linq/attachments.js')
  const id='11111111-1111-4111-9111-111111111111'
  for (const status of ['pending',undefined,'failed']) {
    let downloads=0
    const client=attachments({apiKey:'synthetic',fetchImpl:async (url,opts)=>{
      if (opts.method==='GET') return Response.json({id,status,content_type:'image/jpeg',size_bytes:3,
        download_url:'https://cdn.linqapp.com/photo'})
      downloads++
      return new Response(Uint8Array.of(255,216,255))
    }})
    const read=client.read(id,async()=>{})
    if(status==='failed') await assert.rejects(read,/invalid_attachment/)
    else assert.equal((await read).length,3)
    assert.equal(downloads,status==='failed'?0:1)
  }
})
