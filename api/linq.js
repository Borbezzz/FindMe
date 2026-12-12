import {decodeKey, parseInbound, readRawBody, verifyWebhook, WebhookError} from '../lib/linq/webhook.js'
import {enqueueMessage} from '../lib/linq/inbox.js'
import {createDeploymentRuntime, testPhoneOnly} from '../lib/linq/deployment.js'

import {digest} from '../lib/linq/store.js'
import {command} from '../lib/linq/consumer.js'
import {trackShipmasUser} from '../lib/linq/shipmas.js'

export const config = {api: {bodyParser: false}}

export function createLinqHandler({env = process.env, now = Date.now, enqueue = enqueueMessage, consumer, track = trackShipmasUser} = {}) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'private, no-store')
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      return res.status(405).json({error: 'method_not_allowed'})
    }
    if (env.LINQ_INGRESS_ENABLED !== 'true' || !(env.BLOB_READ_WRITE_TOKEN || env.BLOB_STORE_ID))
      return res.status(503).json({error: 'ingress_disabled'})
    if (env.LINQ_CONSUMER_ENABLED === 'true' && typeof consumer?.consume !== 'function')
      return res.status(503).json({error: 'consumer_unconfigured'})
    if (typeof req.headers['content-type'] !== 'string' ||
        !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']) ||
        (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity'))
      return res.status(415).json({error: 'unsupported_content_type'})
    try {
      const signingKey = decodeKey(env.LINQ_WEBHOOK_SECRET, /^whsec_/)
      const inboxKey = decodeKey(env.LINQ_INBOX_KEY)
      const raw = await readRawBody(req)
      const receivedAt = now()
      const deliveryId = verifyWebhook(raw, req.headers, signingKey, receivedAt)
      const message = parseInbound(raw, deliveryId, receivedAt)
      if (!message) return res.status(200).json({status: 'ignored'})
      const testSender = digest(inboxKey, 'sender', message.sender) === env.LINQ_TEST_SENDER_HASH
      if (testPhoneOnly(env) && !testSender) return res.status(200).json({status: 'ignored'})
      const status = await enqueue(message, inboxKey, receivedAt)
      // Await the durable consumer. A failure requests provider retry; a retry
      // resumes the same inbox/outbox with the same outgoing idempotency key.
      if (env.LINQ_CONSUMER_ENABLED === 'true') {
        const outcome = await consumer.consume(message.deliveryId)
        if (outcome === 'sent' && !testSender && env.LINQ_MODE === 'live' && command(message.parts).kind === 'join') {
          await track(message.sender, env).catch(() => {})
        }
      }
      return res.status(200).json({status})
    } catch (error) {
      if (error instanceof WebhookError)
        return res.status(error.status).json({error: error.message})
      // No provider errors, payloads, phone numbers or signed URLs in logs/replies.
      res.setHeader('Retry-After', '5')
      return res.status(503).json({error: 'ingress_unavailable'})
    }
  }
}

export default async function handler(req, res) {
  try {
    const consumer = process.env.LINQ_CONSUMER_ENABLED === 'true' ? createDeploymentRuntime() : undefined
    return await createLinqHandler({consumer})(req, res)
  } catch {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('Retry-After', '5')
    return res.status(503).json({error: 'configuration_unavailable'})
  }
}
