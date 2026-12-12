import {createHmac, timingSafeEqual} from 'node:crypto'

export const MAX_BODY_BYTES = 256 * 1024
export const RETENTION_MS = 24 * 60 * 60 * 1000
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(value)
const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max

export class WebhookError extends Error {
  constructor(status, code) { super(code); this.status = status }
}

export function decodeKey(value, prefix = '') {
  const encoded = typeof value === 'string' ? value.replace(prefix, '') : ''
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length !== 32 || bytes.toString('base64') !== encoded)
    throw new WebhookError(503, 'configuration_unavailable')
  return bytes
}

// Verify the exact bytes before decoding JSON. Legacy X-Webhook-* headers are
// deliberately not an authentication fallback for this new subscription.
export function verifyWebhook(raw, headers, key, now = Date.now()) {
  const id = headers['webhook-id']
  const timestamp = headers['webhook-timestamp']
  const signature = headers['webhook-signature']
  if (!identifier(id) || typeof timestamp !== 'string' || !/^\d{1,12}$/.test(timestamp) ||
      Math.abs(now - Number(timestamp) * 1000) > 300000 ||
      typeof signature !== 'string' || signature.length > 4096)
    throw new WebhookError(401, 'invalid_signature')
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.`).update(raw).digest()
  const valid = signature.split(' ').some(part => {
    if (!/^v1,[A-Za-z0-9+/]{43}=$/.test(part)) return false
    const candidate = Buffer.from(part.slice(3), 'base64')
    return candidate.length === expected.length && timingSafeEqual(candidate, expected)
  })
  if (!valid) throw new WebhookError(401, 'invalid_signature')
  return id
}

export async function readRawBody(req) {
  const length = req.headers['content-length']
  if (length !== undefined && (typeof length !== 'string' || !/^\d+$/.test(length)))
    throw new WebhookError(400, 'invalid_request')
  if (Number(length) > MAX_BODY_BYTES) throw new WebhookError(413, 'body_too_large')
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    // A parsed object or a previously decoded string cannot preserve signed bytes.
    if (!Buffer.isBuffer(chunk)) throw new WebhookError(400, 'raw_body_required')
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new WebhookError(413, 'body_too_large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export function parseInbound(raw, deliveryId, now = Date.now()) {
  let event
  try { event = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(raw)) }
  catch { throw new WebhookError(400, 'invalid_payload') }
  const invalid = () => { throw new WebhookError(400, 'invalid_payload') }
  if (!event || event.event_id !== deliveryId || event.api_version !== 'v3' ||
      event.webhook_version !== '2026-02-03' || !text(event.event_type, 100)) invalid()
  if (event.event_type !== 'message.received') return null
  const createdAt = typeof event.created_at === 'string' ? Date.parse(event.created_at) : NaN
  if (!Number.isFinite(createdAt) || createdAt > now + 300000) invalid()
  // Old events cannot create new jobs after their deduplication records expire.
  if (createdAt + RETENTION_MS <= now) return null
  const data = event.data
  if (!data || !data.chat || typeof data.chat.is_group !== 'boolean') invalid()
  if (data.chat.is_group === true || data.direction === 'outbound') return null
  if (data.direction !== 'inbound' || !identifier(data.id) || !identifier(data.chat.id) ||
      data.sender_handle?.is_me !== false || !text(data.sender_handle?.handle, 320) ||
      !Array.isArray(data.parts) || data.parts.length < 1 || data.parts.length > 64) invalid()
  const parts = data.parts.map(part => {
    if (part?.type === 'text') {
      if (!text(part.value, 8192)) invalid()
      return {type: 'text', value: part.value}
    }
    if (part?.type === 'media') {
      if (!identifier(part.id) || !text(part.url, 8192) || !text(part.mime_type, 128) ||
          !Number.isSafeInteger(part.size_bytes) || part.size_bytes < 0) invalid()
      // These are untrusted metadata, not permission to fetch the URL. The future
      // consumer must check consent, origin, redirects, size and decoded pixels.
      return {type: 'media', id: part.id, url: part.url, mimeType: part.mime_type, sizeBytes: part.size_bytes}
    }
    return {type: 'unsupported'}
  })
  return {deliveryId, createdAt, messageId: data.id, chatId: data.chat.id,
    sender: data.sender_handle.handle, parts}
}
