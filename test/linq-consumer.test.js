import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes, randomUUID} from 'node:crypto'
import {createConsumer, command} from '../lib/linq/consumer.js'
import {linqClient} from '../lib/linq/client.js'
import {digest, encryptedStore, update} from '../lib/linq/store.js'
import {createLinqRuntime, drainAll} from '../lib/linq/runtime.js'
import {createEventStore} from '../lib/event-store.js'
import {drainEventFiles} from '../lib/event-cleanup.js'
import {createHostKeys, seal} from '../web/private-search.js'
import {enqueueMessage, inboxPath, openMessage, purgeInbox, readMessage, scrubMessage} from '../lib/linq/inbox.js'
import {guestBridge} from '../lib/guest-bridge.js'
import {events, recoverApprovals} from '../lib/events.js'
import {createDeploymentRuntime} from '../lib/linq/deployment.js'

function memoryBlob() {
  const records = new Map()
  let revision = 0
  return {records,
    async get(path) {
      const entry = records.get(path)
      return entry ? {statusCode: 200, blob: {etag: entry.tag}, stream: new Response(entry.body).body} : null
    },
    async put(path, body, options) {
      const old = records.get(path)
      assert.equal(options.access, 'private')
      if ((old && !options.allowOverwrite) || (options.ifMatch && old?.tag !== options.ifMatch)) throw new Error('conflict')
      records.set(path, {body, tag: String(++revision)})
    },
    async del(paths) { for (const path of [paths].flat()) records.delete(path) },
    async list({prefix = '', cursor, limit = 1000}) {
      const keys = [...records.keys()].filter(k => k.startsWith(prefix) && (!cursor || k > cursor)).sort()
      const blobs = keys.slice(0, limit).map(pathname => ({pathname}))
      return {hasMore: keys.length > limit, blobs, cursor: blobs.at(-1)?.pathname}
    }}
}

function setup() {
  const key = randomBytes(32), storage = memoryBlob()
  let time = Date.parse('2026-12-12T13:00:00Z')
  const now = () => time
  const sender = 'synthetic-guest@example.invalid', chatId = randomUUID()
  const senderHash = digest(key, 'sender', sender)
  const grant = {eventId: randomUUID(), grantId: randomUUID(), expiresAt: now() + 3600000}
  const invitation = `${randomBytes(24).toString('hex')}.${randomBytes(24).toString('hex')}`
  const cameras = new Map(), approvals = new Map(), sent = new Map()
  const calls = {redeem: 0, camera: 0, manual: 0, cancel: 0, posts: 0}
  const flags = {active: true, erased: true, group: false, wrongPeer: false, failPost: false, lostResponse: false, beforeLookup: null}
  const bridge = {
    async redeemGuest(args) {
      calls.redeem++
      if (args.invitation !== invitation || !flags.active) throw new Error('guest_unavailable')
      return grant
    },
    async cameraLink(args) {
      calls.camera++
      if (!cameras.has(args.operationId)) cameras.set(args.operationId,
        {url: `https://example.invalid/event.html#${randomBytes(24).toString('hex')}`, expiresAt: args.expiresAt})
      return cameras.get(args.operationId)
    },
    async getGrant() { return flags.active ? grant : null },
    async requestManual() { calls.manual++ },
    async cancelScope() { calls.cancel++; flags.active = false; return {revoked: true, erased: flags.erased} },
    async getApproval({approvalId}) { return approvals.get(approvalId) }
  }
  const fetchImpl = async (url, options) => {
    assert.equal(options.redirect, 'error')
    if (options.method === 'GET') {
      if (flags.beforeLookup) { const fn = flags.beforeLookup; flags.beforeLookup = null; await fn() }
      return Response.json({id: chatId, is_group: flags.group, handles: [
        {is_me: true, handle: 'synthetic-service@example.invalid'},
        {is_me: false, handle: flags.wrongPeer ? 'different@example.invalid' : sender, status: 'active'}
      ]})
    }
    assert.match(url, /\/messages$/)
    calls.posts++
    if (flags.failPost) throw new Error('synthetic outage with sensitive details')
    const body = JSON.parse(options.body)
    const id = body.message.idempotency_key
    assert.equal(options.headers['Idempotency-Key'], undefined)
    if (!sent.has(id)) sent.set(id, body.message.parts[0].value)
    if (flags.lostResponse) {flags.lostResponse = false; throw new Error('response lost')}
    return Response.json({})
  }
  const store = encryptedStore(key, {storage, now})
  const make = () => createConsumer({store, bridge, key, now, origin: 'https://example.invalid',
    client: linqClient({apiKey: 'synthetic-key', key, fetchImpl}),
    purgeInbox: scope => purgeInbox(scope, key, storage, now())})
  const message = (text, extra = {}) => ({deliveryId: randomUUID(), messageId: randomUUID(),
    chatId, senderHash, createdAt: now(), parts: [{type: 'text', value: text}], ...extra})
  const approve = () => {
    const approvalId = randomUUID()
    const ids = {eventId: grant.eventId, grantId: grant.grantId, approvalId}
    approvals.set(approvalId, {...ids, approved: true, hostVerified: true, count: 2,
      url: `https://example.invalid/event.html#${randomBytes(24).toString('hex')}`, expiresAt: now() + 600000})
    return ids
  }
  return {key, store, storage, now, tick: (ms = 1) => {time += ms}, sender, chatId, senderHash, grant,
    invitation, cameras, approvals, sent, calls, flags, bridge, make, message, approve, fetchImpl}
}

function checkMessageLinks(sent) {
  for (const text of sent.values()) {
    const urls = text.match(/https?:\/\/\S+/gi) ?? []
    const intro = text.includes('Terms: ')
    assert.deepEqual(urls, intro ? ['https://example.invalid/terms.html#messages'] : [])
    if (intro) assert.match(text, /18\+.*face matching/)
  }
}

test('JOIN uses a host invite, links only to the messaging terms, and deduplicates concurrent retries', async () => {
  const f = setup(), m = f.message(`JOIN ${f.invitation}`)
  const results = await Promise.allSettled(Array.from({length: 6}, () => f.make().processMessage(m)))
  assert.equal(results.filter(r => r.status === 'fulfilled' && r.value === 'sent').length, 1)
  assert.equal(f.sent.size, 1)
  assert.equal(f.calls.redeem, 1)
  assert.equal(await f.make().processMessage({...m, deliveryId: randomUUID()}), 'duplicate')
  const [reply] = f.sent.values()
  assert.match(reply, /first and last name.*\nExample: I AGREE Alex Smith/)
  assert.match(reply, /\n\n2\. Wait for our reply.*\n\n3\. Send one selfie without a caption/)
  assert.match(reply, /on our server/)
  assert.match(reply, /Terms: https:\/\/example\.invalid\/terms\.html#messages\n\nSTOP/)
  checkMessageLinks(f.sent)
  const onDisk = JSON.stringify([...f.storage.records.values()])
  for (const value of [f.invitation, f.sender, f.chatId, f.grant.grantId, [...f.cameras.values()][0].url])
    assert.equal(onDisk.includes(value), false)
})

test('an unknown host invite cannot create a camera link or expose event information', async () => {
  const f = setup()
  assert.equal(await f.make().processMessage(f.message(`JOIN ${randomBytes(24).toString('hex')}.${randomBytes(24).toString('hex')}`)), 'cancelled')
  assert.equal(f.calls.camera, 0)
  assert.equal(f.sent.size, 0)
})

test('outbox survives a lost send response and a fresh consumer without minting another link', async () => {
  const f = setup(), m = f.message(`JOIN ${f.invitation}`)
  f.flags.lostResponse = true
  await assert.rejects(f.make().processMessage(m), /consumer_unavailable/)
  assert.equal(f.sent.size, 1)
  assert.equal(await f.make().processMessage(m), 'sent')
  assert.equal(f.sent.size, 1)
  assert.equal(f.calls.camera, 1)
  assert.equal(f.calls.posts, 2)
})

test('attachments are rejected without downloading and MANUAL never bypasses selfie consent', async () => {
  const f = setup(), consumer = f.make()
  await consumer.processMessage(f.message('', {parts: [{type: 'media'}]}))
  assert.match([...f.sent.values()][0], /not downloaded/)
  assert.equal(f.calls.redeem, 0)
  assert.equal(await consumer.processMessage(f.message('MANUAL')), 'sent')
  await consumer.processMessage(f.message(`JOIN ${f.invitation}`))
  await consumer.processMessage(f.message('MANUAL'))
  assert.equal(f.calls.manual, 0)
})

test('current private chat and exact recipient are checked before every send', async () => {
  for (const flag of ['group', 'wrongPeer']) {
    const f = setup()
    f.flags[flag] = true
    await assert.rejects(f.make().processMessage(f.message(`JOIN ${f.invitation}`)), /consumer_unavailable/)
    assert.equal(f.calls.posts, 0)
  }
})

test('approval is authoritative, scoped, host verified and rechecked after provider lookup', async () => {
  for (const patch of [{approved: false}, {hostVerified: false}, {eventId: randomUUID()},
    {url: 'https://different.invalid/#secret'}, {url: 'https://example.invalid/?secret=x'}, {count: 501}]) {
    const f = setup(), consumer = f.make()
    await consumer.processMessage(f.message(`JOIN ${f.invitation}`))
    const approval = f.approve()
    Object.assign(f.approvals.get(approval.approvalId), patch)
    assert.equal(await consumer.notifyApproved(approval), 'cancelled')
    assert.equal(f.sent.size, 1)
  }
  const f = setup(), consumer = f.make()
  await consumer.processMessage(f.message(`JOIN ${f.invitation}`))
  const approval = f.approve()
  f.flags.beforeLookup = () => f.approvals.delete(approval.approvalId)
  assert.equal(await consumer.notifyApproved(approval), 'cancelled')
  assert.equal(f.sent.size, 1)
})

test('initial approval delivers once; additional releases require explicit opt-in', async () => {
  const f = setup(), consumer = f.make()
  await consumer.processMessage(f.message(`JOIN ${f.invitation}`))
  const first = f.approve()
  assert.equal(await consumer.notifyApproved(first), 'sent')
  assert.equal(await f.make().notifyApproved(first), 'duplicate')
  assert.equal(await consumer.notifyApproved(f.approve()), 'cancelled')
  await consumer.processMessage(f.message('ALERTS ON'))
  assert.equal(await consumer.notifyApproved({...f.approve(), late: true}), 'sent')
  await consumer.processMessage(f.message('ALERTS OFF'))
  assert.equal(await consumer.notifyApproved({...f.approve(), late: true}), 'cancelled')
  assert.equal(f.sent.size, 5)
})

test('STOP wins over media, blocks pending sends, and stale JOIN cannot reopen the session', async () => {
  const f = setup(), consumer = f.make(), join = f.message(`JOIN ${f.invitation}`)
  await consumer.processMessage(join)
  await consumer.processMessage(f.message('ALERTS ON'))
  const approval = f.approve()
  f.tick()
  f.flags.beforeLookup = () => consumer.processMessage(f.message('', {parts: [
    {type: 'media'}, {type: 'text', value: 'STOP'}]}))
  assert.equal(await consumer.notifyApproved({...approval, late: true}), 'cancelled')
  assert.equal(await consumer.processMessage({...join, messageId: randomUUID()}), 'cancelled')
  assert.equal(f.sent.size, 2)
  f.tick()
  assert.equal(await consumer.processMessage(f.message('ALERTS ON')), 'cancelled')
  assert.equal(await consumer.notifyApproved({...f.approve(), late: true}), 'cancelled')
})

test('DELETE remains blocked until revocation/erasure succeeds and removes encrypted outbox content', async () => {
  const f = setup(), consumer = f.make()
  await consumer.processMessage(f.message(`JOIN ${f.invitation}`))
  f.flags.failPost = true
  await assert.rejects(consumer.notifyApproved(f.approve()), /consumer_unavailable/)
  f.tick()
  const deletion = f.message('DELETE')
  f.flags.erased = false
  await assert.rejects(consumer.processMessage(deletion), /deletion_pending/)
  f.tick()
  assert.equal(await consumer.processMessage(f.message(`JOIN ${f.invitation}`)), 'cancelled')
  f.flags.erased = true
  assert.equal(await f.make().processMessage(deletion), 'deleted')
  assert.equal(await consumer.notifyApproved(f.approve()), 'cancelled')
  for (const path of f.storage.records.keys()) {
    const id = path.replace('linq/state/', '').replace('.json', '')
    const value = (await f.store.read(id))?.value
    assert.equal(JSON.stringify(value).includes('https://'), false)
    assert.equal(JSON.stringify(value).includes(f.chatId), false)
  }
})

test('host revocation cancels pending deliveries and calls scoped erasure', async () => {
  const f = setup(), consumer = f.make()
  await consumer.processMessage(f.message(`JOIN ${f.invitation}`))
  await consumer.revoke(f.grant)
  assert.equal(f.calls.cancel, 1)
  assert.equal(await consumer.notifyApproved(f.approve()), 'cancelled')
})

test('expired replies are cancelled on retry without minting another camera link', async () => {
  const f = setup(), m = f.message(`JOIN ${f.invitation}`)
  f.flags.failPost = true
  await assert.rejects(f.make().processMessage(m), /consumer_unavailable/)
  f.tick(600001)
  f.flags.failPost = false
  assert.equal(await f.make().processMessage(m), 'cancelled')
  assert.equal(f.calls.camera, 1)
  assert.equal(f.sent.size, 0)
})

test('encrypted CAS state authenticates paths and cannot lose concurrent updates', async () => {
  const f = setup(), id = `session/${'a'.repeat(64)}`
  await Promise.all(Array.from({length: 6}, () => update(f.store, id, value => ({count: (value?.count || 0) + 1}))))
  assert.equal((await f.store.read(id)).value.count, 6)
  f.storage.records.set(`linq/state/session/${'b'.repeat(64)}.json`, f.storage.records.get(`linq/state/${id}.json`))
  await assert.rejects(f.store.read(`session/${'b'.repeat(64)}`), /state_unavailable/)
})

test('consumed inbox keeps a dedupe tombstone and DELETE purges other queued content', async () => {
  const f = setup()
  const raw = text => ({...f.message(text), sender: f.sender})
  const a = raw('private command'), b = raw('second private command')
  await enqueueMessage(a, f.key, f.now(), f.storage)
  await enqueueMessage(b, f.key, f.now(), f.storage)
  await scrubMessage(await readMessage(a.deliveryId, f.storage), f.key, f.storage, f.now())
  assert.equal(await enqueueMessage(a, f.key, f.now(), f.storage), 'duplicate')
  await purgeInbox({chatId: f.chatId, senderHash: f.senderHash}, f.key, f.storage, f.now())
  assert.deepEqual(openMessage((await readMessage(b.deliveryId, f.storage)).record, f.key, f.now()),
    {deliveryId: b.deliveryId, consumed: true})
})

test('runtime resumes durable inbox and tombstones only after successful consumption', async () => {
  const f = setup(), m = {...f.message(`JOIN ${f.invitation}`), sender: f.sender}
  await enqueueMessage(m, f.key, f.now(), f.storage)
  const runtime = () => createLinqRuntime({bridge: f.bridge, now: f.now, storage: f.storage, fetchImpl: f.fetchImpl,
    env: {LINQ_INBOX_KEY: f.key.toString('base64'), LINQ_API_V3_API_KEY: 'synthetic-key', FINDME_PRIVATE_ORIGIN: 'https://example.invalid'}})
  f.flags.failPost = true
  await assert.rejects(runtime().consume(m.deliveryId), /consumer_unavailable/)
  f.flags.failPost = false
  assert.equal(await runtime().consume(m.deliveryId), 'sent')
  assert.equal(await runtime().consume(m.deliveryId), 'duplicate')
  assert.equal(f.sent.size, 1)
})

test('command parser prioritizes withdrawal and does not accept arbitrary invitation URLs', () => {
  assert.equal(command([{type: 'text', value: 'STOP'}, {type: 'text', value: 'DELETE'}]).kind, 'delete')
  assert.equal(command([{type: 'text', value: 'JOIN https://example.invalid/secret'}]).kind, 'help')
})

test('STOP while a grant lookup is pending is checked again before send', async () => {
  const f = setup(), consumer = f.make()
  await consumer.processMessage(f.message(`JOIN ${f.invitation}`))
  const original = f.bridge.getGrant
  let blocked = false
  f.bridge.getGrant = async () => {
    const status = await original()
    if (!blocked) {blocked = true; f.tick(); await consumer.processMessage(f.message('STOP'))}
    return status
  }
  assert.equal(await consumer.notifyApproved(f.approve()), 'cancelled')
  assert.equal(f.sent.size, 1)
})

test('durable approval dispatch retries on a fresh runtime after a provider outage', async () => {
  const f = setup()
  const runtime = () => createLinqRuntime({bridge: f.bridge, now: f.now, storage: f.storage, fetchImpl: f.fetchImpl,
    env: {LINQ_INBOX_KEY: f.key.toString('base64'), LINQ_API_V3_API_KEY: 'synthetic-key', FINDME_PRIVATE_ORIGIN: 'https://example.invalid'}})
  const m = {...f.message(`JOIN ${f.invitation}`), sender: f.sender}
  await enqueueMessage(m, f.key, f.now(), f.storage)
  await runtime().consume(m.deliveryId)
  f.flags.failPost = true
  const approval = f.approve()
  assert.equal(await runtime().notifyApproved(approval), 'queued')
  f.flags.failPost = false
  assert.deepEqual(await runtime().drain(), {processed: 1, failed: 0})
  assert.equal(f.sent.size, 2)
  assert.equal(await runtime().notifyApproved(approval), 'duplicate')
  assert.deepEqual(await runtime().drain(), {processed: 0, failed: 0})
})

test('deployment refuses implicit production, missing consented configuration and disabled ingress', () => {
  for (const env of [{}, {VERCEL_ENV: 'production', LINQ_CONSUMER_ENABLED: 'true', LINQ_INGRESS_ENABLED: 'true'},
    {VERCEL_ENV: 'preview', LINQ_CONSUMER_ENABLED: 'true'}])
    assert.throws(() => createDeploymentRuntime(env), /messaging_disabled/)
})

async function integration() {
  const f = setup()
  const eventStore = createEventStore(f.storage)
  const signingKey = randomBytes(32)
  let runtime, cameraAccess
  const restart = () => {
    const bridge = guestBridge({store: eventStore, origin: 'https://example.invalid', signingKey, now: f.now})
    // Exercise existing browser grants without extracting credentials from guest texts.
    const cameraLink = bridge.cameraLink
    bridge.cameraLink = async args => {
      const result = await cameraLink({...args,chatOnly:false})
      cameraAccess = Object.fromEntries(new URLSearchParams(new URL(result.url).hash.slice(1)))
      return result
    }
    runtime = createLinqRuntime({bridge, now: f.now, storage: f.storage, fetchImpl: f.fetchImpl,
      env: {LINQ_INBOX_KEY: f.key.toString('base64'), LINQ_API_V3_API_KEY: 'synthetic-key', FINDME_PRIVATE_ORIGIN: 'https://example.invalid'}})
  }
  restart()
  const service = events(eventStore, 'synthetic-host-code', f.now, {
    notifyApproved: ids => runtime.notifyApproved(ids), revoke: ids => runtime.revoke(ids)
  })
  const host = await service({action: 'create', code: 'synthetic-host-code', name: 'Synthetic event'})
  const invite = await service({...host, action: 'invite', keys: await createHostKeys(host)})
  const queue = async (text, createdAt = f.now()) => {
    const m = {...f.message(text, {createdAt}), sender: f.sender}
    await enqueueMessage(m, f.key, f.now(), f.storage)
    return m.deliveryId
  }
  const consume = id => runtime.consume(id)
  const send = async text => { f.tick(); return consume(await queue(text)) }
  const inviteUrl = `https://example.invalid/event.html#event=${invite.event}&secret=${invite.secret}`
  const view = () => service({...host, action: 'view'})
  const info = async () => JSON.parse((await eventStore.read(host.event + '/info')).data.toString())
  const session = async () => (await f.store.read('session/' + digest(f.key, 'scope', f.chatId + '\0' + f.senderHash))).value
  const upload = async () => {
    const jpeg = Buffer.concat([Buffer.from([255,216,255]),randomBytes(20),Buffer.from([255,217])]).toString('base64')
    await service({...host, action: 'upload', consent: true, jpeg})
    const {photos, requests} = await view()
    return {...host, action: 'approve', id: requests[0].id, photos, verified: true}
  }
  const galleries = () => [...f.sent.values()].filter(text => text.startsWith('FindMe found'))
  const join = 'JOIN ' + inviteUrl
  const withSearch = async () => {
    assert.equal(await send(join), 'sent')
    const access = cameraAccess
    const {pub} = await service({...access, action: 'view'})
    const search = await seal(host.event, pub, [Array(128).fill(0.02)])
    const guest = await service({...access, action: 'request', label: 'Synthetic', consent: true, search})
    const ref = host.event + '/' + (await info()).requests[0].ref
    return {guest, ref}
  }
  const failWrite = prefix => {
    const put = f.storage.put
    f.storage.put = async (path, ...args) => {
      if (!path.startsWith(prefix)) return put(path, ...args)
      f.storage.put = put
      throw new Error('simulated write failure')
    }
  }
  const drain = async limit => assert.equal((await drainAll(runtime, limit)).failed, 0)
  return {...f, service, host, invite, inviteUrl, join, withSearch, view, info, session, queue, consume,
    camera: () => cameraAccess,
    gallery: async () => ({event:host.event, secret:(await info()).requests[0].release.secret}),
    send, upload, galleries, restart, failWrite, drain}
}

test('real A bridge round trip: JOIN URL, selfie request, approval, late opt-in, STOP, rejoin and DELETE', async () => {
  const f = await integration()
  const {service, host, invite, inviteUrl, send} = f
  assert.equal(await send(`JOIN ${inviteUrl}`), 'sent')
  const cameraAccess = f.camera()
  assert.equal((await service({...cameraAccess, action: 'view'})).role, 'invite')
  assert.equal(await send('MANUAL'), 'sent')
  assert.equal((await f.view()).requests.length, 0)
  const {pub} = await service({...cameraAccess,action:'view'})
  const search = await seal(host.event,pub,[Array(128).fill(.02)])
  await service({...cameraAccess,action:'request',label:'Guest',search,consent:true})
  const approval = await f.upload()
  await service(approval)
  assert.equal(f.sent.size, 3)
  checkMessageLinks(f.sent)
  const galleryAccess = await f.gallery()
  assert.equal((await service({...galleryAccess, action: 'view'})).photos.length, 1)
  await service(approval)
  assert.equal(f.galleries().length, 1)
  await send('ALERTS ON')
  await service(approval)
  assert.equal(f.galleries().length, 1, 'an unchanged selection is not a late upload')
  assert.equal((await service({...galleryAccess, action: 'view'})).photos.length, 1)
  const late = await f.upload()
  await service(late)
  assert.equal(f.galleries().length, 2)
  const access = await f.gallery()
  await service({...late, photos: [...late.photos].reverse()})
  await service(late)
  await f.drain()
  assert.equal(f.galleries().length, 2)
  assert.deepEqual((await service({...access, action: 'view'})).photos, late.photos)
  await send('ALERTS OFF')
  await service(await f.upload())
  assert.equal(f.galleries().length, 2)
  await send('ALERTS ON')
  await send('STOP')
  await service(await f.upload())
  assert.equal(f.galleries().length, 2)
  await assert.rejects(service({...galleryAccess, action: 'view'}))
  assert.equal(await send('ALERTS ON'), 'cancelled', 'STOP requires a new host invite session')
  assert.equal(await send(`JOIN ${invite.event}.${invite.secret}`), 'sent')
  const grant = f.camera()
  await service({...grant,action:'request',label:'Guest',search,consent:true})
  const view = await service({...host, action: 'view'})
  assert.equal(view.requests.length, 1)
  assert.equal(await send('DELETE'), 'deleted')
  assert.equal((await service({...host, action: 'view'})).requests.length, 0)
  await f.drain()
})

test('delayed STOP cannot swallow DELETE, even with the same command timestamp', async () => {
  for (const offset of [1000, 0]) {
    const f = await integration()
    await f.withSearch()
    const grant = (await f.session()).grant
    const t = f.now() + 1
    f.tick(2001)
    const stop = await f.queue('STOP', t)
    const deletion = await f.queue('DELETE', t + offset)
    assert.equal(await f.consume(stop), 'stopped')
    assert.equal((await f.view()).requests.length, 1)
    f.tick(100)
    assert.equal(await f.consume(deletion), 'deleted')
    assert.deepEqual((await f.view()).requests, [])
    assert.ok(!(await f.info()).grants.some(g => g.id === grant.grantId))
    assert.equal(await f.consume(stop), 'duplicate')
    assert.equal(await f.consume(deletion), 'duplicate')
  }
})

test('delayed controls from before a fresh JOIN leave the new session untouched', async () => {
  const f = await integration()
  await f.withSearch()
  await f.send('STOP')
  f.tick()
  const old = f.now()
  await f.withSearch()
  const session = await f.session()
  const {requests} = await f.view()
  for (const text of ['STOP', 'DELETE']) {
    assert.equal(await f.consume(await f.queue(text, old)), 'cancelled')
    assert.deepEqual(await f.session(), session)
    assert.deepEqual((await f.view()).requests, requests)
  }
  await f.service(await f.upload())
  assert.equal(f.galleries().length, 1)
})

test('interrupted DELETE resumes after purge via delivery retry or drain across restarts', async () => {
  for (const viaDrain of [false, true]) {
    const f = await integration()
    await f.withSearch()
    f.flags.failPost = true
    await f.service(await f.upload())
    f.flags.failPost = false
    const queued = await f.queue('private command')
    const foreign = {...f.message('unrelated'), sender: 'other@example.invalid'}
    await enqueueMessage(foreign, f.key, f.now(), f.storage)
    f.tick()
    const id = await f.queue('DELETE')
    const content = async id => openMessage((await readMessage(id, f.storage)).record, f.key, f.now())
    f.failWrite('linq/state/operation/')
    await assert.rejects(f.consume(id), /state_unavailable/)
    assert.equal((await content(queued)).consumed, true)
    assert.equal((await f.session()).deleting, true)
    assert.equal((await f.session()).blocked, true)
    assert.equal(await f.send(f.join), 'cancelled')
    f.restart()
    if (viaDrain) await f.drain(1)
    else assert.equal(await f.consume(id), 'deleted')
    assert.equal(await f.consume(id), 'duplicate')
    assert.equal((await f.session()).deleting, false)
    assert.equal((await f.session()).blocked, true)
    assert.deepEqual((await f.view()).requests, [])
    assert.deepEqual((await f.info()).grants, [])
    assert.deepEqual((await content(foreign.deliveryId)).parts, foreign.parts)
    await f.drain()
    assert.equal(f.galleries().length, 0)
    for (const path of f.storage.records.keys()) {
      if (!path.startsWith('linq/state/')) continue
      const value = (await f.store.read(path.slice('linq/state/'.length, -5))).value
      assert.ok(!JSON.stringify(value).includes(f.chatId))
      assert.ok(!JSON.stringify(value).includes('https://'))
    }
    assert.equal(await f.send(f.join), 'sent')
    assert.equal((await f.session()).alerts, false)
  }
})

test('first gallery survives failure before dispatch persistence and retries the original approval', async () => {
  for (const viaDrain of [true, false]) {
    const f = await integration()
    await f.withSearch()
    await f.send('ALERTS OFF')
    const approval = await f.upload()
    f.failWrite('linq/state/dispatch/')
    await f.service(approval)
    const original = (await f.info()).requests[0].release
    assert.equal(original.notificationPending, true)
    assert.equal(original.late, false)
    assert.equal(f.galleries().length, 0)
    f.restart()
    if (viaDrain) await f.drain(1)
    else await f.service(approval)
    assert.equal(f.galleries().length, 1)
    const release = (await f.info()).requests[0].release
    assert.equal(release.id, original.id)
    assert.equal(release.secret, original.secret)
    assert.ok(!release.notificationPending)
    assert.equal((await f.session()).firstApproval, original.id)
    await f.service(approval)
    await f.drain()
    assert.equal(f.galleries().length, 1)
  }
})

test('lost gallery response retries one original message key after durable handoff', async () => {
  const f = await integration()
  await f.withSearch()
  f.flags.lostResponse = true
  const count = f.calls.posts
  await f.service(await f.upload())
  assert.ok(!(await f.info()).requests[0].release.notificationPending)
  assert.equal(f.galleries().length, 1)
  f.restart()
  await f.drain()
  await f.drain()
  assert.equal(f.calls.posts, count + 2)
  assert.equal(f.galleries().length, 1)
})

test('pending gallery recovery rechecks STOP, revocation, removal, expiry and supersession', async () => {
  for (const action of ['STOP', 'revoke', 'remove', 'expire', 'replace']) {
    const f = await integration()
    await f.withSearch()
    const approval = await f.upload()
    f.failWrite('linq/state/dispatch/')
    await f.service(approval)
    if (action === 'STOP') await f.send('STOP')
    else if (action === 'expire') f.tick(3600001)
    else if (action === 'replace') await f.service(await f.upload())
    else await f.service({...f.host, action, photos: approval.photos})
    f.restart()
    await f.drain()
    assert.equal(f.galleries().length, 0, action)
  }
})

test('DELETE blocks JOIN until the final delivery scrub succeeds', async () => {
  const f = await integration()
  await f.withSearch()
  const id = await f.queue('DELETE')
  f.failWrite(inboxPath(id))
  await assert.rejects(f.consume(id), /simulated write failure/)
  assert.equal((await f.session()).deleting, true)
  assert.equal(await f.send(f.join), 'cancelled')
  f.restart()
  await f.drain()
  assert.equal(await f.consume(id), 'duplicate')
  assert.equal(await f.send(f.join), 'sent')
})

test('a failed event acknowledgement reuses the durable receipt without sending twice', async () => {
  const f = await integration()
  await f.withSearch()
  const approval = await f.upload()
  f.flags.beforeLookup = () => f.failWrite(f.host.event + '/info')
  await f.service(approval)
  assert.equal((await f.info()).requests[0].release.notificationPending, true)
  assert.equal(f.galleries().length, 1)
  f.restart()
  await f.drain(1)
  assert.ok(!(await f.info()).requests[0].release.notificationPending)
  assert.equal(f.galleries().length, 1)
})

test('renewal and removal-only approvals rotate links without late alerts', async () => {
  const f = await integration()
  await f.withSearch()
  await f.send('ALERTS ON')
  const first = await f.upload()
  const both = await f.upload()
  await f.service(both)
  const release = async () => (await f.info()).requests[0].release
  const initial = await release()
  f.tick()
  await f.service({...both, renew: true})
  const renewed = await release()
  assert.notEqual(renewed.id, initial.id)
  assert.notEqual(renewed.secret, initial.secret)
  await f.service(first)
  assert.notEqual((await release()).id, renewed.id)
  await f.drain()
  assert.equal(f.galleries().length, 1)
})

test('a delayed acknowledgement cannot clear a newer pending release', async () => {
  const f = await integration()
  await f.withSearch()
  await f.send('ALERTS ON')
  const first = await f.upload()
  f.flags.beforeLookup = async () => {
    const replacement = await f.upload()
    f.failWrite('linq/state/dispatch/')
    await f.service(replacement)
  }
  await f.service(first)
  const {release} = (await f.info()).requests[0]
  assert.equal(release.notificationPending, true)
  assert.equal(release.late, true)
  assert.equal(f.galleries().length, 0)
  f.restart()
  await f.drain(1)
  assert.equal(f.galleries().length, 1)
  assert.match(f.galleries()[0], /FindMe found 2 photos/)
  assert.ok(!(await f.info()).requests[0].release.notificationPending)
})

test('ALERTS OFF cancels a pending late gallery before recovery', async () => {
  const f = await integration()
  await f.withSearch()
  await f.service(await f.upload())
  await f.send('ALERTS ON')
  f.failWrite('linq/state/dispatch/')
  await f.service(await f.upload())
  assert.equal((await f.info()).requests[0].release.late, true)
  await f.send('ALERTS OFF')
  f.restart()
  await f.drain(1)
  await f.send('ALERTS ON')
  await f.drain()
  assert.equal(f.galleries().length, 1)
})

test('failed file deletion keeps a durable cleanup reference after access is removed', async () => {
  for (const action of ['withdraw', 'approve', 'dismiss', 'revoke', 'delete']) {
    const f = await integration()
    const {guest, ref} = await f.withSearch()
    const approval = await f.upload()
    const remove = f.storage.del
    f.storage.del = async paths => {
      if (![paths].flat().includes(ref)) return remove(paths)
      f.storage.del = remove
      if (action === 'approve') return // A successful response alone does not prove removal.
      throw new Error('simulated removal failure')
    }
    const request = action === 'withdraw' ? {...guest, action} : {...approval, action}
    const result = await f.service(request)
    assert.equal(result.cleanupPending, true, action)
    assert.ok(f.storage.records.has(ref))
    assert.ok((await f.info()).cleanup.files.includes(ref.split('/')[1]))
    await assert.rejects(f.service({...f.host, action: 'search', id: approval.id}))
    if (action !== 'approve') await assert.rejects(f.service({...guest, action: 'view'}))
    if (action === 'delete') {
      await assert.rejects(f.view())
      assert.deepEqual(Object.keys(await f.info()).sort(), ['cleanup', 'deleted'])
    }
    f.restart()
    await f.drain(1)
    await f.drain(1)
    assert.ok(!f.storage.records.has(ref), action)
    if (action === 'delete') {
      assert.ok(!f.storage.records.has(f.host.event + '/info'))
      assert.ok(!f.storage.records.has(f.host.event + '/' + approval.photos[0]))
    } else {
      assert.ok(!(await f.info()).cleanup)
      assert.ok(f.storage.records.has(f.host.event + '/' + approval.photos[0]))
    }
    assert.equal(f.galleries().length, action === 'approve' ? 1 : 0)
  }
})

test('a failed first revocation write survives request removal and even full event deletion', async () => {
  for (const action of ['withdraw', 'dismiss', 'revoke', 'delete']) {
    const f = await integration()
    const {guest} = await f.withSearch()
    const id = (await f.view()).requests[0].id
    await f.send('ALERTS ON')
    const queued = await f.queue('private command')
    f.failWrite('linq/state/dispatch/')
    const result = await f.service(action === 'withdraw' ? {...guest, action} : {...f.host, action, id})
    assert.equal(result.cleanupPending, true)
    assert.equal((await f.info()).cleanup.revocations.length, 1)
    await assert.rejects(f.service({...guest, action: 'view'}))
    if (action === 'revoke') await f.service({...f.host, action: 'revoke'})
    f.restart()
    await f.drain(1)
    const session = await f.session()
    assert.equal(session.alerts, false, action)
    assert.equal(session.blocked, true)
    assert.equal(session.grant, undefined)
    assert.equal(await f.consume(queued), 'duplicate')
    if (action === 'delete') assert.ok(!f.storage.records.has(f.host.event + '/info'))
    else assert.ok(!(await f.info()).cleanup)
  }
})

test('files-only recovery cannot acknowledge a failed Linq revocation', async () => {
  const f = await integration()
  const {guest, ref} = await f.withSearch()
  const remove = f.storage.del
  f.storage.del = async () => { throw new Error('simulated removal failure') }
  f.failWrite('linq/state/dispatch/')
  await f.service({...guest, action: 'withdraw'})
  f.storage.del = remove
  const posts = f.calls.posts
  const result = await drainEventFiles(createEventStore(f.storage), f.storage.list)
  assert.deepEqual(result, {processed: 1, failed: 0})
  assert.equal(f.storage.records.has(ref), false)
  assert.equal((await f.info()).cleanup.revocations.length, 1)
  assert.equal(f.calls.posts, posts)
  await f.drain()
  assert.equal((await f.session()).blocked, true)
})

test('older alert preferences cannot override newer ones and OFF wins a tie', async () => {
  for (const [old, current, gap] of [['ON','OFF',1], ['ON','OFF',0], ['OFF','ON',1]]) {
    const f = await integration()
    await f.withSearch()
    f.tick()
    const delayed = await f.queue('ALERTS ' + old)
    f.tick(gap)
    await f.consume(await f.queue('ALERTS ' + current))
    f.restart()
    assert.equal(await f.consume(delayed), 'cancelled')
    assert.equal((await f.session()).alerts, current === 'ON')
    await f.service(await f.upload())
    await f.service(await f.upload())
    assert.equal(f.galleries().length, current === 'ON' ? 2 : 1)
  }
})

test('a delayed opt-in cannot transfer to a new JOIN or revive earlier late releases', async () => {
  const f = await integration()
  await f.withSearch()
  await f.send('STOP')
  f.tick()
  const stale = await f.queue('ALERTS ON')
  await f.withSearch()
  assert.equal(await f.consume(stale), 'cancelled')
  assert.equal((await f.session()).alerts, false)
  await f.service(await f.upload())
  f.failWrite('linq/state/dispatch/')
  await f.service(await f.upload())
  await f.send('ALERTS ON')
  await f.drain()
  assert.equal(f.galleries().length, 1)
  await f.service(await f.upload())
  assert.equal(f.galleries().length, 2)
})

test('a newer JOIN remains queued across delayed DELETE and host revocation recovery', async () => {
  for (const kind of ['delete', 'dismiss']) {
    const f = await integration()
    await f.withSearch()
    const old = await f.queue('private command')
    f.tick()
    const deletion = await f.queue('DELETE')
    if (kind === 'dismiss') {
      f.failWrite('linq/state/dispatch/')
      await f.service({...f.host, action: 'dismiss', id: (await f.view()).requests[0].id})
    }
    f.tick(1000)
    const join = await f.queue(f.join)
    f.tick(1000)
    if (kind === 'delete') assert.equal(await f.consume(deletion), 'deleted')
    else await f.drain()
    assert.equal(await f.consume(old), 'duplicate')
    assert.equal(await f.consume(join), 'sent')
    assert.equal((await f.session()).alerts, false)
  }
})

test('expired linked galleries require explicit verified renewal without a new notification', async () => {
  const f = await integration()
  await f.withSearch()
  const approval = await f.upload()
  await f.service(approval)
  const old = (await f.info()).requests[0].release
  f.tick(3600001)
  const request = (await f.view()).requests[0]
  assert.equal(request.shared, false)
  assert.deepEqual(request.renewalPhotos, approval.photos)
  await assert.rejects(f.service(approval), {status: 409})
  await assert.rejects(f.service({...approval, verified: false, renew: true}), {status: 400})
  const {renewal} = await f.service({...approval, renew: true})
  assert.ok(renewal.expires > f.now())
  assert.notEqual(renewal.secret, old.secret)
  assert.deepEqual((await f.service({...renewal, action: 'view'})).photos, approval.photos)
  await assert.rejects(f.service({...renewal, secret: old.secret, action: 'view'}))
  await f.drain()
  assert.equal(f.galleries().length, 1)
  await f.send('STOP')
  await assert.rejects(f.service({...approval, renew: true}))
})

async function directFixture({privateTest=false,album=false,image,downloadError=false}={}){
  const f=setup(),store=createEventStore(f.storage),origin='https://example.invalid'
  const bridge=guestBridge({store,origin,signingKey:randomBytes(32),now:f.now})
  const calls=[],direct=[],batches=[],attachment=randomUUID()
  const fetchImpl=async(url,options)=>{
    if(url.includes('/attachments/')){
      calls.push(options.method)
      if(options.method==='DELETE')return new Response(null,{status:204})
      return Response.json({id:attachment,content_type:'image/jpeg',status:'pending',size_bytes:image?.length??3,
        download_url:'https://cdn.linqapp.com/photo.jpg'})
    }
    if(url==='https://cdn.linqapp.com/photo.jpg'){
      assert.equal(options.headers,undefined)
      assert.equal(options.redirect,'error')
      calls.push('download')
      if(downloadError)return new Response(null,{status:503})
      return new Response(image??Uint8Array.of(1,2,3))
    }
    if(options.method==='POST'){
      const {parts,idempotency_key:id}=JSON.parse(options.body).message
      const photos=parts.filter(p=>p.type==='media')
      if(photos.length){
        batches.push({id,size:photos.length})
        if(!f.sent.has(id)&&!f.flags.failPost)direct.push(...photos)
        if(f.flags.loseBatch===batches.length)f.flags.lostResponse=true
        const response=await f.fetchImpl(url,options)
        await f.flags.afterBatch?.()
        return response
      }
    }
    return f.fetchImpl(url,options)
  }
  const client=linqClient({apiKey:'synthetic',key:f.key,fetchImpl})
  const query=Float32Array.from({length:128},(_,i)=>i/500)
  const consumer=createConsumer({store:f.store,bridge,key:f.key,now:f.now,client,origin,
    recognise:image?undefined:async bytes=>{assert.equal(bytes.length,3);return query.slice()}})
  const service=events(store,'test',f.now,{notifyApproved:consumer.notifyApproved,revoke:consumer.revoke})
  const host=await service({action:'create',code:'test',name:'Sample'})
  const keys=await createHostKeys(host)
  const invite=await service({...host,action:'invite',keys,album,confirmSharing:album})
  const jpeg=Buffer.concat([Buffer.from([255,216,255]),randomBytes(20),Buffer.from([255,217])])
  await service({...host,action:'upload',consent:true,jpeg:jpeg.toString('base64')})
  if(privateTest){
    const path=host.event+'/info',entry=await store.read(path)
    await store.write(path,JSON.stringify({...JSON.parse(entry.data),testSender:f.senderHash}),entry.tag)
  }
  const send=async text=>{f.tick();return consumer.processMessage(f.message(text))}
  const photo=()=>{f.tick();return f.message('',{parts:[{type:'media',id:attachment}]})}
  await send('JOIN '+invite.event+'.'+invite.secret)
  const call=(action,fields={})=>service({...host,action,...fields})
  return {...f,send,call,photo,consumer,calls,direct,batches,bridge,host,eventStore:store,query,jpeg,join:'JOIN '+invite.event+'.'+invite.secret}
}

test('one consented attachment becomes an encrypted request and only the approved shot reaches chat',async()=>{
  const f=await directFixture()
  await f.consumer.processMessage(f.photo())
  assert.deepEqual(f.calls,[])
  await f.send('I AGREE Jo Smith')
  const msg=f.photo()
  assert.equal(await f.consumer.processMessage(msg),'sent')
  assert.equal(await f.consumer.processMessage(msg),'duplicate')
  assert.deepEqual(f.calls,['GET','download','DELETE'])
  const {requests,photos}=await f.call('view')
  assert.equal(requests.length,1)
  const [{id,label,direct,auto}]=requests
  assert.equal(label,'Jo Smith')
  assert.equal(direct,true)
  assert.equal(auto,false)
  const {keys,search}=await f.call('search',{id})
  const {openSearch}=await import('../web/private-search.js')
  assert.deepEqual(await openSearch(f.host,keys,search),[f.query])
  await assert.rejects(f.call('approve',{id,photos,automatic:true}),{status:400})
  assert.equal(f.direct.length,0)
  await f.call('approve',{id,photos,verified:true})
  assert.equal(f.direct.length,1)
  const token=new URL(f.direct[0].url).searchParams.get('photo')
  assert.deepEqual(await f.bridge.media(token),f.jpeg)
  await assert.rejects(f.bridge.media(token+'a'))
  await f.send('DELETE')
  await assert.rejects(f.bridge.media(token))
})

test('the legacy auto-approval shortcut stays limited to the registered single-photo test',async()=>{
  const f=await directFixture({privateTest:true})
  assert.match([...f.sent.values()][0],/sends a match automatically/)
  await f.send('I AGREE Test Guest')
  await f.consumer.processMessage(f.photo())
  const {requests,photos,testOnly}=await f.call('view')
  assert.equal(testOnly,true)
  assert.equal(requests[0].auto,true)
  await f.call('approve',{id:requests[0].id,photos,automatic:true})
  assert.equal(f.direct.length,1)
  assert.match([...f.sent.values()].at(-1),/FindMe matched 1 photo/)
  await f.send('STOP')
  await assert.rejects(f.bridge.media(new URL(f.direct[0].url).searchParams.get('photo')))
})

test('stale consent, duplicate images and STOP never authorise downloads',async()=>{
  for(const which of ['expired','multiple','stopped']){
    const f=await directFixture()
    await f.send('I AGREE Guest Smith')
    if(which==='expired')f.tick(601000)
    if(which==='stopped')await f.send('STOP')
    const image=f.photo()
    if(which==='multiple')image.parts.push(image.parts[0])
    await f.consumer.processMessage(image)
    assert.deepEqual(f.calls,[])
  }
})

async function matchChat(f,matching){
  const {album}=await import('../web/album.js')
  const {sealIndex}=await import('../web/photo-index.js')
  const {photos}=await f.call('view')
  for(const id of photos){
    const faces=matching?[f.query]:[Float32Array.from(f.query,n=>n+1)]
    await f.call('index',{id,index:await sealIndex(f.host,id,faces)})
  }
  const snapshot=await f.call('view'),[item]=snapshot.requests
  assert.equal(item.albumSearch,true)
  const library=album(f.host,f.call)
  await library.load(snapshot,()=>{})
  await library.scan(snapshot.requests)
  const result={id:item.id,scanned:photos,photos:library.hits(item.id)}
  library.clear()
  return result
}

test('an earlier chat selfie resumes once the album is indexed, with no manual step or duplicate send',async()=>{
  const f=await directFixture({album:true})
  await f.send('I AGREE Test Guest')
  await f.consumer.processMessage(f.photo())
  const path=f.host.event+'/info', entry=await f.eventStore.read(path)
  const info=JSON.parse(entry.data)
  delete info.requests[0].albumSearch
  await f.eventStore.write(path,JSON.stringify(info),entry.tag)
  const {album}=await import('../web/album.js')
  const {sealIndex}=await import('../web/photo-index.js')
  const library=album(f.host,f.call)
  const data=await f.call('view'),[id]=data.photos
  assert.equal(data.requests[0].albumSearch,true)
  assert.equal(await library.finishSearches(data),false)
  assert.equal(f.direct.length,0)
  await f.call('index',{id,index:await sealIndex(f.host,id,[f.query])})
  const indexed=await f.call('view')
  await library.load(indexed,()=>{})
  assert.equal(await library.finishSearches(indexed),true)
  assert.equal(f.direct.length,1)
  assert.match([...f.sent.values()].at(-1),/^FindMe matched 1 photo/)
  assert.equal(await library.finishSearches(await f.call('view')),true)
  assert.equal(f.direct.length,1)
  library.clear()
})

test('automatic chat delivery excludes loose matches from the same album',async()=>{
  const f=await directFixture({album:true})
  await f.call('upload',{consent:true,jpeg:f.jpeg.toString('base64')})
  await f.send('I AGREE Test Guest')
  await f.consumer.processMessage(f.photo())
  const {album}=await import('../web/album.js')
  const {sealIndex}=await import('../web/photo-index.js')
  const {photos}=await f.call('view')
  for(const [i,id] of photos.entries()){
    const face=f.query.slice()
    face[0] += i===0 ? 0.45 : 0.419
    await f.call('index',{id,index:await sealIndex(f.host,id,[face])})
  }
  const library=album(f.host,f.call)
  const data=await f.call('view')
  await library.load(data,()=>{})
  assert.equal(await library.finishSearches(data),true)
  assert.equal(f.direct.length,1)
  assert.equal(new URL(f.direct[0].url).searchParams.get('photo').split('.')[3],photos[1])
  library.clear()
})

test('a chat search sends all four photos in one message without a link or MORE prompt',async()=>{
  const f=await directFixture({album:true})
  assert.match([...f.sent.values()][0],/matching photos here automatically/)
  for(let i=0;i<3;i++)await f.call('upload',{consent:true,jpeg:f.jpeg.toString('base64')})
  await f.send('I AGREE Jo Smith')
  await f.consumer.processMessage(f.photo())
  const receipt=[...f.sent.values()].at(-1)
  assert.match(receipt, /^Selfie received/)
  assert.doesNotMatch(receipt,/approv|host checks|review|minute/i)
  assert.match(receipt, /\n\n.*send your photos here automatically.*no matches/)
  assert.doesNotMatch(receipt, /https?:/)
  await f.send('HELP')
  assert.doesNotMatch([...f.sent.values()].at(-1), /1 minute/)
  const result=await matchChat(f,true)
  assert.equal(result.photos.length,4)
  await f.call('albumResult',result)
  await assert.rejects(f.call('albumResult',result))
  assert.deepEqual((await f.call('view')).requests,[])
  const reply=[...f.sent.values()].at(-1)
  assert.match(reply,/FindMe matched 4 photos/)
  assert.doesNotMatch(reply,/MORE|https?:/)
  assert.deepEqual(f.batches.map(b=>b.size),[4])
  assert.equal(new Set(f.direct.map(m=>m.url)).size,4)
  checkMessageLinks(f.sent)
  await f.send('HELP')
  assert.match([...f.sent.values()].at(-1), /search is complete/)
  await f.send('MORE 2')
  assert.equal(f.direct.length,4)
  f.tick(600001)
  await assert.rejects(f.bridge.media(new URL(f.direct[0].url).searchParams.get('photo')))
})

async function largeSearch(count){
  const f=await directFixture({album:true})
  for(let i=1;i<count;i++)await f.call('upload',{consent:true,jpeg:f.jpeg.toString('base64')})
  await f.send('I AGREE Test Guest')
  await f.consumer.processMessage(f.photo())
  const result=await matchChat(f,true)
  return {...f,result}
}

test('the 40 URL limit splits large releases automatically, in match order',async()=>{
  for(const [size,expected] of [[40,[40]],[46,[40,6]],[81,[40,40,1]]]){
    const f=await largeSearch(size)
    await f.call('albumResult',f.result)
    assert.deepEqual(f.batches.map(b=>b.size),expected)
    assert.equal(new Set(f.batches.map(b=>b.id)).size,expected.length)
    assert.deepEqual(f.direct.map(m=>new URL(m.url).searchParams.get('photo').split('.')[3]),f.result.photos)
    for(const {id} of f.batches)assert.doesNotMatch(f.sent.get(id),/MORE|https?:/)
    checkMessageLinks(f.sent)
    if(size===46)assert.match([...f.sent.values()].at(-1),/Photos 41–46 of 46/)
  }
})

test('a lost second reply retries only that batch with the same key, then sends the rest',async()=>{
  const f=await largeSearch(81)
  f.flags.loseBatch=2
  await f.call('albumResult',f.result)
  assert.deepEqual(f.batches.map(b=>b.size),[40,40])
  await recoverApprovals(f.eventStore,f.host.event,f.now,f.consumer.notifyApproved)
  assert.deepEqual(f.batches.map(b=>b.size),[40,40,40,1])
  assert.equal(f.batches[1].id,f.batches[2].id)
  assert.equal(f.direct.length,81)
  assert.equal(new Set(f.direct.map(m=>m.url)).size,81)
})

test('STOP, DELETE, expiry and revocation each block the next batch',async()=>{
  for(const command of ['STOP','DELETE','expiry','revoke']){
    const f=await largeSearch(41)
    f.flags.afterBatch=async()=>{
      if(command==='expiry')f.tick(600001)
      else if(command==='revoke')await f.call('revoke')
      else await f.send(command)
    }
    await f.call('albumResult',f.result)
    assert.deepEqual(f.batches.map(b=>b.size),[40])
    await assert.rejects(f.bridge.media(new URL(f.direct[0].url).searchParams.get('photo')))
  }
})

test('a JOIN-only chat gets exactly one no-match reply, and STOP or DELETE blocks results in flight',async()=>{
  for(const command of [null,'STOP','DELETE']){
    const f=await directFixture()
    await f.send('I AGREE Jo Smith')
    await f.consumer.processMessage(f.photo())
    const result=await matchChat(f,!!command)
    const before=f.sent.size
    if(command){
      await f.send(command)
      await assert.rejects(f.call('albumResult',result))
      assert.equal(f.sent.size,before)
    }else{
      assert.deepEqual(result.photos,[])
      await f.call('albumResult',result)
      await assert.rejects(f.call('albumResult',result))
      assert.equal(f.sent.size,before+1)
      assert.match([...f.sent.values()].at(-1),/^No matches found/)
    }
    assert.equal(f.direct.length,0)
  }
})

test('a first name alone and a photo dated before confirmation cannot authorise a download',async()=>{
  const f=await directFixture()
  for(const input of ['I AGREE', 'I AGREE Jo', 'I AGREE Jo 123']){
    await f.send(input)
    assert.match([...f.sent.values()].at(-1), /both names/)
    await f.consumer.processMessage(f.photo())
    assert.deepEqual(f.calls,[])
  }
  f.flags.beforeLookup = () => f.tick(5000)
  await f.send('I agree  Zoë   de la Cruz')
  assert.match([...f.sent.values()].at(-1), /selfie now/)
  const early=f.photo()
  early.createdAt-=2000
  await f.consumer.processMessage(early)
  assert.match([...f.sent.values()].at(-1), /Wait for our reply/)
  assert.deepEqual(f.calls,[])
  await f.consumer.processMessage(f.photo())
  assert.deepEqual(f.calls,['GET','download','DELETE'])
  assert.equal((await f.call('view')).requests[0].label,'Zoë de la Cruz')
  checkMessageLinks(f.sent)
})

test('repeat JOIN and expired selfie windows give a usable next step',async()=>{
  const f=await directFixture()
  await f.send(f.join)
  assert.match([...f.sent.values()].at(-1), /first and last name/)
  f.tick(601000)
  await f.send('I AGREE Jo Smith')
  assert.match([...f.sent.values()].at(-1), /JOIN message again/)
  await f.send(f.join)
  await f.send('I AGREE Jo Smith')
  await f.consumer.processMessage(f.photo())
  assert.deepEqual(f.calls,['GET','download','DELETE'])
  checkMessageLinks(f.sent)
})

test('a complete JPEG reaches the real face model and a missing face gets a distinct retry',async()=>{
  const {default:sharp}=await import('sharp')
  const image=await sharp({create:{width:320,height:320,channels:3,background:'white'}}).jpeg().toBuffer()
  for(const downloadError of [false,true]){
    const f=await directFixture({image,downloadError})
    await f.send('I AGREE Alex Smith')
    await f.consumer.processMessage(f.photo())
    assert.deepEqual(f.calls,['GET','download','DELETE'])
    const reply=[...f.sent.values()].at(-1)
    assert.match(reply,downloadError?/download your selfie/:/clear close-up/)
    assert.match(reply,/Wait for our reply/)
    assert.doesNotMatch(reply,/Selfie received|1 minute/)
    assert.equal((await f.call('view')).requests.length,0)
  }
})

test('a private chat gets one automatic reply with the organiser tab closed',async()=>{
  const {matcher}=await import('../worker/host.mjs')
  const {sealIndex}=await import('../web/photo-index.js')
  for(const found of [true,false]){
    const f=await directFixture({album:true})
    const check=matcher(f.host,f.call)
    await f.send('I AGREE Test Guest')
    await f.consumer.processMessage(f.photo())
    await check()
    assert.equal(f.direct.length,0)
    const [id]=(await f.call('view')).photos
    await f.call('index',{id,index:await sealIndex(f.host,id,found?[f.query]:[])})
    assert.equal((await check()).finished,true)
    const count=f.sent.size
    await check()
    assert.equal(f.sent.size,count)
    assert.equal(f.direct.length,found?1:0)
    assert.match([...f.sent.values()].at(-1),found?/^FindMe matched 1 photo/:/^No matches found/)
  }
})

test('a queued JOIN from an older deployment keeps its grant and drops stale host checks on retry',async()=>{
  const f=setup()
  const initial=f.message('JOIN '+f.invitation)
  f.flags.failPost=true
  await assert.rejects(f.make().processMessage(initial),/consumer_unavailable/)
  const id=digest(f.key,'message',initial.chatId+'\0'+initial.messageId)
  await update(f.store,'operation/'+id,op=>({...op,plan:{...op.plan,text:'Your host checks photos before sharing.'}}))
  f.flags.failPost=false
  assert.equal(await f.make().processMessage(initial),'sent')
  assert.equal(await f.make().processMessage(initial),'duplicate')
  assert.equal(f.calls.redeem,1)
  assert.equal(f.sent.size,1)
  assert.match([...f.sent.values()][0],/matching photos here automatically/)
  checkMessageLinks(f.sent)
})
