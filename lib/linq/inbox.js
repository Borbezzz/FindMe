// Request the original bytes. Compressed Blob responses can return weak ETags that fail If-Match.
import {createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID} from 'node:crypto'
import {put, get, list, del} from '@vercel/blob'
import {RETENTION_MS} from './webhook.js'

const aad = record => Buffer.from(JSON.stringify([
  record.version, record.deliveryKey, record.jobId, record.receivedAt, record.expiresAt
]))

export function sealMessage(message, key, now = Date.now()) {
  const deliveryKey = createHash('sha256').update(message.deliveryId).digest('hex')
  const record = {version: 1, deliveryKey, jobId: randomUUID(), receivedAt: now,
    expiresAt: message.createdAt + RETENTION_MS}
  const {sender, ...content} = message
  content.senderHash = createHmac('sha256', key).update('findme:sender:').update(sender).digest('hex')
  return encryptContent(record, content, key)
}

function encryptContent(record, content, key) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aad(record))
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(content), 'utf8'), cipher.final()])
  return {...record, iv: iv.toString('base64'), ciphertext: ciphertext.toString('base64'),
    tag: cipher.getAuthTag().toString('base64')}
}

// For the server-side consumer; never expose this through a browser route.
export function openMessage(record, key, now = Date.now()) {
  if (record.version !== 1 || !Number.isFinite(record.expiresAt) || record.expiresAt <= now)
    throw new Error('inbox_unavailable')
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(record.iv, 'base64'))
    decipher.setAAD(aad(record))
    decipher.setAuthTag(Buffer.from(record.tag, 'base64'))
    const plaintext = Buffer.concat([decipher.update(Buffer.from(record.ciphertext, 'base64')), decipher.final()])
    return JSON.parse(plaintext.toString('utf8'))
  } catch { throw new Error('inbox_unavailable') }
}

export const inboxPath = deliveryId => `linq/inbox/${createHash('sha256').update(deliveryId).digest('hex')}.json`

export async function readMessage(deliveryId, storage = {get}) {
  const result = await storage.get(inboxPath(deliveryId), {
    access: 'private', useCache: false, headers: {'Accept-Encoding':'identity'}, abortSignal: AbortSignal.timeout(6000)
  })
  if (result?.statusCode !== 200 || !result.blob?.etag) throw new Error('inbox_unavailable')
  return {record: await new Response(result.stream).json(), tag: result.blob.etag}
}

// Replace consumed content with an authenticated deduplication tombstone. Do not
// delete it: a delayed callback must not restart the guest workflow.
export async function scrubMessage(entry, key, storage = {put}, now = Date.now()) {
  const content = openMessage(entry.record, key, now)
  if (content.consumed) return
  const tombstone = encryptContent(entry.record, {deliveryId: content.deliveryId, consumed: true}, key)
  await storage.put(inboxPath(content.deliveryId), JSON.stringify(tombstone), {
    access: 'private', addRandomSuffix: false, allowOverwrite: true, ifMatch: entry.tag,
    contentType: 'application/json', ttlDays: 1, abortSignal: AbortSignal.timeout(6000)
  })
}

export async function purgeInbox({chatId, senderHash, excludeDeliveryId, through = Infinity}, key, storage = {get, put, list, del}, now = Date.now()) {
  // Keep the triggering DELETE retryable until operation cleanup has committed.
  const keep = excludeDeliveryId && inboxPath(excludeDeliveryId)
  let cursor
  do {
    const page = await storage.list({prefix: 'linq/inbox/', cursor, limit: 100, abortSignal: AbortSignal.timeout(6000)})
    for (const blob of page.blobs) {
      if (blob.pathname === keep) continue
      const result = await storage.get(blob.pathname, {access: 'private', useCache: false, headers: {'Accept-Encoding':'identity'}, abortSignal: AbortSignal.timeout(6000)})
      if (result?.statusCode !== 200) throw new Error('deletion_pending')
      const record = await new Response(result.stream).json()
      // Decrypt expired entries solely for erasure; never process them. Their
      // provider events are too old to be accepted, so no tombstone is needed.
      const message = openMessage(record, key, Math.min(now, record.expiresAt - 1))
      if (message.chatId === chatId && message.senderHash === senderHash && message.createdAt <= through) {
        if (record.expiresAt <= now) {
          await storage.del(blob.pathname, {ifMatch: result.blob.etag, abortSignal: AbortSignal.timeout(6000)})
          if (await storage.get(blob.pathname, {access: 'private', useCache: false, headers: {'Accept-Encoding':'identity'}, abortSignal: AbortSignal.timeout(6000)}))
            throw new Error('deletion_pending')
        } else {
          await scrubMessage({record, tag: result.blob.etag}, key, storage, now)
          const after = await readMessage(message.deliveryId, storage)
          if (!openMessage(after.record, key, now).consumed) throw new Error('deletion_pending')
        }
      }
    }
    cursor = page.hasMore ? page.cursor : undefined
  } while (cursor)
}

export async function enqueueMessage(message, key, now = Date.now(), storage = {put, get}) {
  const record = sealMessage(message, key, now)
  const path = inboxPath(message.deliveryId)
  const abortSignal = AbortSignal.timeout(6000)
  try {
    await storage.put(path, JSON.stringify(record), {
      access: 'private', addRandomSuffix: false, allowOverwrite: false,
      contentType: 'application/json', ttlDays: 1,
      abortSignal
    })
    return 'queued'
  } catch (error) {
    // The SDK does not expose a distinct "already exists" error. Confirm the
    // durable record rather than guessing from exception text. This also recovers
    // a successful write whose response was lost. Never read before the write.
    const existing = await storage.get(path, {access: 'private', useCache: false, headers: {'Accept-Encoding':'identity'}, abortSignal})
    if (existing?.statusCode === 200) {
      const saved = await new Response(existing.stream).json()
      if (saved.deliveryKey === record.deliveryKey && openMessage(saved, key, now).deliveryId === message.deliveryId)
        return 'duplicate'
    }
    throw error
  }
}
