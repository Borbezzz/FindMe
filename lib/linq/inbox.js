import {createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID} from 'node:crypto'
import {put, get} from '@vercel/blob'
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
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aad(record))
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(content), 'utf8'), cipher.final()])
  return {...record, iv: iv.toString('base64'), ciphertext: ciphertext.toString('base64'),
    tag: cipher.getAuthTag().toString('base64')}
}

// For a future server-side consumer; never expose this through a browser route.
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

export async function enqueueMessage(message, key, now = Date.now(), storage = {put, get}) {
  const record = sealMessage(message, key, now)
  const path = `linq/inbox/${record.deliveryKey}.json`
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
    const existing = await storage.get(path, {access: 'private', useCache: false, abortSignal})
    if (existing?.statusCode === 200) {
      const saved = await new Response(existing.stream).json()
      if (saved.deliveryKey === record.deliveryKey && openMessage(saved, key, now).deliveryId === message.deliveryId)
        return 'duplicate'
    }
    throw error
  }
}
