// Request the original bytes. Compressed Blob responses can return weak ETags that fail If-Match.
import {createCipheriv, createDecipheriv, createHmac, randomBytes} from 'node:crypto'
import {get, put, BlobPreconditionFailedError} from '@vercel/blob'
import {RETENTION_MS} from './webhook.js'

export const digest = (key, purpose, value) => createHmac('sha256', key)
  .update(`findme:${purpose}:`).update(value).digest('hex')

// All session/operation contents are encrypted. Paths contain only keyed hashes;
// AAD binds the ciphertext to its path and expiry, preventing record substitution.
export function encryptedStore(key, {storage = {get, put}, now = Date.now} = {}) {
  const pathFor = id => {
    if (!/^(?:session|operation|grant|dispatch)\/[a-f0-9]{64}$/.test(id)) throw new Error('invalid_state_key')
    return `linq/state/${id}.json`
  }
  const read = async id => {
    const path = pathFor(id)
    const result = await storage.get(path, {access: 'private', useCache: false, headers: {'Accept-Encoding':'identity'}, abortSignal: AbortSignal.timeout(6000)})
    if (!result || result.statusCode === 404) return null
    if (result.statusCode !== 200 || !result.blob?.etag) throw new Error('state_unavailable')
    try {
      const record = await new Response(result.stream).json()
      if (record.version !== 1 || !Number.isFinite(record.expiresAt)) throw new Error()
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(record.iv, 'base64'))
      decipher.setAAD(Buffer.from(JSON.stringify([path, 1, record.expiresAt])))
      decipher.setAuthTag(Buffer.from(record.tag, 'base64'))
      const value = JSON.parse(Buffer.concat([decipher.update(Buffer.from(record.ciphertext, 'base64')), decipher.final()]).toString())
      // Keep the tag when expired so the next CAS can replace the expired record.
      return {value: record.expiresAt > now() ? value : null, tag: result.blob.etag}
    } catch { throw new Error('state_unavailable') }
  }
  const write = async (id, value, tag) => {
    const path = pathFor(id)
    const expiresAt = now() + RETENTION_MS + 300000
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(Buffer.from(JSON.stringify([path, 1, expiresAt])))
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
    try {
      await storage.put(path, JSON.stringify({version: 1, expiresAt, iv: iv.toString('base64'),
        ciphertext: ciphertext.toString('base64'), tag: cipher.getAuthTag().toString('base64')}), {
        access: 'private', addRandomSuffix: false, allowOverwrite: Boolean(tag),
        ...(tag ? {ifMatch: tag} : {}), contentType: 'application/json', ttlDays: 2,
        abortSignal: AbortSignal.timeout(6000)
      })
      return true
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError) return false
      // Includes atomic-create conflict and a successful write with lost response.
      // Retry only if an authenticated read proves state changed.
      const current = await read(id)
      if (current && current.tag !== tag) return false
      throw new Error('state_unavailable')
    }
  }
  return {read, write}
}

// mutate is synchronous and side-effect free: a CAS conflict may call it again.
export async function update(store, id, mutate) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const entry = await store.read(id)
    const next = mutate(entry?.value ? structuredClone(entry.value) : null)
    if (next === undefined) return entry?.value ?? null
    if (await store.write(id, next, entry?.tag)) return next
  }
  throw new Error('state_busy')
}
