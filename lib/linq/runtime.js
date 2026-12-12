import {get, put, list, del} from '@vercel/blob'
import {decodeKey} from './webhook.js'
import {encryptedStore, digest, update} from './store.js'
import {openMessage, purgeInbox, readMessage, scrubMessage} from './inbox.js'
import {linqClient} from './client.js'
import {createConsumer} from './consumer.js'
import {isRandomId} from '../../worker/match.js'

// Composition point for A's server-only bridge. There is deliberately no public
// notify route: callers cannot submit their own gallery URL or approval boolean.
export function createLinqRuntime({bridge, env = process.env, now = Date.now,
  storage = {get, put, list, del}, fetchImpl = fetch}) {
  const key = decodeKey(env.LINQ_INBOX_KEY)
  const state = encryptedStore(key, {storage, now})
  const consumer = createConsumer({key, bridge, now, origin: env.FINDME_PRIVATE_ORIGIN,
    store: state,
    client: linqClient({apiKey: env.LINQ_API_V3_API_KEY, key, fetchImpl}),
    purgeInbox: scope => purgeInbox(scope, key, storage, now())})
  const dispatch = async (id, task) => {
    if (!task || task.done) return 'duplicate'
    const status = await consumer[task.kind](task.payload)
    await update(state, id, () => ({done: true}))
    return status
  }
  const queue = kind => async input => {
    const {eventId, grantId, approvalId, late = false} = input
    if (![eventId, grantId].every(isRandomId) ||
        (kind === 'notifyApproved' && (!isRandomId(approvalId) || typeof late !== 'boolean')))
      throw new Error('invalid_notification')
    // Never persist arbitrary caller fields, URLs or approval assertions.
    const payload = kind === 'notifyApproved' ? {eventId, grantId, approvalId, late} : {eventId, grantId}
    const id = `dispatch/${digest(key, kind, `${eventId}:${grantId}:${approvalId || ''}`)}`
    const task = await update(state, id, old => old ? undefined : {kind, payload})
    try { return await dispatch(id, task) }
    catch { return 'queued' } // Durable retry remains; no provider details escape.
  }
  return {notifyApproved: queue('notifyApproved'), revoke: queue('revoke'),
    async drain({cursor, limit = 20} = {}) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('invalid_batch')
      const page = await storage.list({prefix: 'linq/state/dispatch/', cursor, limit, abortSignal: AbortSignal.timeout(6000)})
      const pending = []
      for (const blob of page.blobs) {
        const id = blob.pathname.replace('linq/state/', '').replace(/\.json$/, '')
        const task = (await state.read(id))?.value
        if (task && !task.done) pending.push({id, task})
      }
      pending.sort((a, b) => Number(b.task.kind === 'revoke') - Number(a.task.kind === 'revoke'))
      let processed = 0, failed = 0
      for (const {id, task} of pending) {
        try {await dispatch(id, task); processed++} catch {failed++}
      }
      return {processed, failed, ...(page.hasMore ? {cursor: page.cursor} : {})}
    }, async consume(deliveryId) {
    const entry = await readMessage(deliveryId, storage)
    const message = openMessage(entry.record, key, now())
    if (message.consumed) return 'duplicate'
    const status = await consumer.processMessage(message)
    // DELETE may already have scrubbed this record. Reload its CAS tag.
    await scrubMessage(await readMessage(deliveryId, storage), key, storage, now())
    return status
  }}
}
