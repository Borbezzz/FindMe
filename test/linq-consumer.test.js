import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes, randomUUID} from 'node:crypto'
import {createConsumer, command} from '../lib/linq/consumer.js'
import {linqClient} from '../lib/linq/client.js'
import {digest, encryptedStore, update} from '../lib/linq/store.js'
import {createLinqRuntime} from '../lib/linq/runtime.js'
import {enqueueMessage, openMessage, purgeInbox, readMessage, scrubMessage} from '../lib/linq/inbox.js'
import {guestBridge} from '../lib/guest-bridge.js'
import {events} from '../lib/events.js'
import {createPreviewRuntime} from '../lib/linq/preview.js'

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
    async del(path) { records.delete(path) },
    async list({prefix}) {
      return {hasMore: false, blobs: [...records.keys()].filter(k => k.startsWith(prefix)).map(pathname => ({pathname}))}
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

test('JOIN uses a host invite, persists a stable camera reply, and deduplicates concurrent retries', async () => {
  const f = setup(), m = f.message(`JOIN ${f.invitation}`)
  const results = await Promise.allSettled(Array.from({length: 6}, () => f.make().processMessage(m)))
  assert.equal(results.filter(r => r.status === 'fulfilled' && r.value === 'sent').length, 1)
  assert.equal(f.sent.size, 1)
  assert.equal(f.calls.redeem, 1)
  assert.equal(await f.make().processMessage({...m, deliveryId: randomUUID()}), 'duplicate')
  assert.match([...f.sent.values()][0], /selfie locally/)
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

test('attachments are rejected without downloading; manual requests need a valid grant', async () => {
  const f = setup(), consumer = f.make()
  await consumer.processMessage(f.message('', {parts: [{type: 'media'}]}))
  assert.match([...f.sent.values()][0], /not downloaded/)
  assert.equal(f.calls.redeem, 0)
  assert.equal(await consumer.processMessage(f.message('MANUAL')), 'cancelled')
  await consumer.processMessage(f.message(`JOIN ${f.invitation}`))
  await consumer.processMessage(f.message('MANUAL'))
  assert.equal(f.calls.manual, 1)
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
    {url: 'https://different.invalid/#secret'}, {url: 'https://example.invalid/?secret=x'}, {count: 31}]) {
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

test('preview composition refuses production, missing consented configuration and disabled ingress', () => {
  for (const env of [{}, {VERCEL_ENV: 'production', LINQ_CONSUMER_ENABLED: 'true', LINQ_INGRESS_ENABLED: 'true'},
    {VERCEL_ENV: 'preview', LINQ_CONSUMER_ENABLED: 'true'}])
    assert.throws(() => createPreviewRuntime(env), /preview_disabled/)
})

test('real A bridge round trip: JOIN URL, manual request, approval, late opt-in, STOP, rejoin and DELETE', async () => {
  const f = setup()
  const eventStore = {
    async read(path) {
      const r = await f.storage.get(path)
      return r ? {data: Buffer.from(await new Response(r.stream).arrayBuffer()), tag: r.blob.etag} : null
    },
    async write(path, data, tag) {await f.storage.put(path, data, {access: 'private', allowOverwrite: !!tag, ifMatch: tag})},
    async remove(paths) {for (const path of paths) await f.storage.del(path)}
  }
  const bridge = guestBridge({store: eventStore, origin: 'https://example.invalid', signingKey: randomBytes(32), now: f.now})
  const runtime = createLinqRuntime({bridge, now: f.now, storage: f.storage, fetchImpl: f.fetchImpl,
    env: {LINQ_INBOX_KEY: f.key.toString('base64'), LINQ_API_V3_API_KEY: 'synthetic-key', FINDME_PRIVATE_ORIGIN: 'https://example.invalid'}})
  const service = events(eventStore, 'synthetic-host-code', f.now,
    {notifyApproved: runtime.notifyApproved, revoke: runtime.revoke})
  const host = await service({action: 'create', code: 'synthetic-host-code', name: 'Synthetic event'})
  const invite = await service({...host, action: 'invite'})
  const send = async text => {
    f.tick()
    const m = {...f.message(text), sender: f.sender}
    await enqueueMessage(m, f.key, f.now(), f.storage)
    return runtime.consume(m.deliveryId)
  }
  const inviteUrl = `https://example.invalid/event.html#event=${invite.event}&secret=${invite.secret}`
  assert.equal(await send(`JOIN ${inviteUrl}`), 'sent')
  const camera = new URL([...f.sent.values()][0].match(/https:\/\/\S+/)[0])
  const cameraAccess = Object.fromEntries(new URLSearchParams(camera.hash.slice(1)))
  assert.equal((await service({...cameraAccess, action: 'view'})).role, 'invite')
  assert.equal(await send('MANUAL'), 'sent')
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(20), Buffer.from([0xff, 0xd9])]).toString('base64')
  await service({...host, action: 'upload', consent: true, jpeg})
  let view = await service({...host, action: 'view'})
  const approval = {...host, action: 'approve', id: view.requests[0].id, photos: view.photos, verified: true}
  await service(approval)
  assert.equal(f.sent.size, 3)
  const gallery = new URL([...f.sent.values()][2].match(/https:\/\/\S+/)[0])
  const galleryAccess = Object.fromEntries(new URLSearchParams(gallery.hash.slice(1)))
  assert.equal((await service({...galleryAccess, action: 'view'})).photos.length, 1)
  await service(approval)
  assert.equal(f.sent.size, 3, 'late approval is suppressed until opted in')
  await send('ALERTS ON')
  await service(approval)
  assert.equal(f.sent.size, 5)
  await send('STOP')
  await assert.rejects(service({...galleryAccess, action: 'view'}))
  assert.equal(await send('ALERTS ON'), 'cancelled', 'STOP requires a new host invite session')
  assert.equal(await send(`JOIN ${invite.event}.${invite.secret}`), 'sent')
  await send('MANUAL')
  view = await service({...host, action: 'view'})
  assert.equal(view.requests.length, 1)
  assert.equal(await send('DELETE'), 'deleted')
  assert.equal((await service({...host, action: 'view'})).requests.length, 0)
  assert.equal((await runtime.drain()).failed, 0)
})
