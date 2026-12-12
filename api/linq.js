import {decodeKey, parseInbound, readRawBody, verifyWebhook, WebhookError} from '../lib/linq/webhook.js'
import {enqueueMessage} from '../lib/linq/inbox.js'

export const config = {api: {bodyParser: false}}

export function createLinqHandler({env = process.env, now = Date.now, enqueue = enqueueMessage} = {}) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'private, no-store')
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      return res.status(405).json({error: 'method_not_allowed'})
    }
    if (env.LINQ_INGRESS_ENABLED !== 'true' || !(env.BLOB_READ_WRITE_TOKEN || env.BLOB_STORE_ID))
      return res.status(503).json({error: 'ingress_disabled'})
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
      const status = await enqueue(message, inboxKey, receivedAt)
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

export default createLinqHandler()
