import {get, put, list, del} from '@vercel/blob'
import {decodeKey} from './webhook.js'
import {createEventStore} from '../event-store.js'
import {recoverApprovals} from '../events.js'
import {recoverCleanup} from '../event-cleanup.js'
import {encryptedStore, digest, update} from './store.js'
import {openMessage, purgeInbox, readMessage, scrubMessage} from './inbox.js'
import {linqClient} from './client.js'
import {createConsumer} from './consumer.js'
import {isRandomId} from '../../worker/match.js'

// Only the event service can trigger a notification. The bridge checks the
// approval and supplies the gallery URL before delivery.
export function createLinqRuntime({bridge, env = process.env, now = Date.now,
  storage = {get, put, list, del}, fetchImpl = fetch}) {
  const key = decodeKey(env.LINQ_INBOX_KEY)
  const state = encryptedStore(key, {storage, now})
  const finish = async deliveryId => {
    const entry = await readMessage(deliveryId, storage)
    await scrubMessage(entry, key, storage, now())
  }

  const consumer = createConsumer({key, bridge, now, origin: env.FINDME_PRIVATE_ORIGIN,
    store: state,
    client: linqClient({apiKey: env.LINQ_API_V3_API_KEY, key, fetchImpl}),
    finishDeletion: finish,
    purgeInbox: scope => purgeInbox(scope, key, storage, now())})
  const dispatch = async (id, task) => {
    if (!task || task.done) return 'duplicate'
    const status = await consumer[task.kind](task.payload)
    await update(state, id, () => ({done: true}))
    return status
  }
  const queue = kind => async input => {
    const {eventId, grantId, approvalId, late = false, through = now()} = input
    if (![eventId, grantId].every(isRandomId) ||
        (kind === 'revoke' && (!Number.isSafeInteger(through) || through <= 0 || through > now() + 300000)) ||
        (kind === 'notifyApproved' && (!isRandomId(approvalId) || typeof late !== 'boolean')))
      throw new Error('invalid_notification')
    // Never persist arbitrary caller fields, URLs or approval assertions.
    const payload = kind === 'notifyApproved' ? {eventId, grantId, approvalId, late} : {eventId, grantId, through}
    const id = `dispatch/${digest(key, kind, `${eventId}:${grantId}:${approvalId || ''}`)}`
    const task = await update(state, id, old => old ? undefined : {kind, payload})
    try { return await dispatch(id, task) }
    catch { return 'queued' } // Durable retry remains; no provider details escape.
  }
  const notifyApproved = queue('notifyApproved')
  const revoke = queue('revoke')
  const eventStore = createEventStore(storage)

  // Complete pending erasures before any sends. One bounded page per phase
  // per call. Keep the storage cursor paired with the prefix that produced it.
  const prefixes = ['linq/state/session/', 'linq/state/dispatch/', '']
  async function drain({cursor, limit = 20} = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('invalid_batch')
    let processed = 0, failed = 0
    for (let phase = cursor?.phase ?? 0; phase < prefixes.length; phase++) {
      const prefix = prefixes[phase]
      const page = await storage.list({prefix, cursor: cursor?.phase === phase ? cursor.after : undefined,
        limit, abortSignal: AbortSignal.timeout(6000)})
      const pending = []
      for (const {pathname} of page.blobs) {
        try {
          if (!prefix) {
            // Event metadata is stored at the root. Never load photos or search packets.
            const event = /^([a-f0-9]{48})\/info$/.exec(pathname)?.[1]
            if (!event) continue
            const cleanup = await recoverCleanup(eventStore, event, revoke)
            processed += cleanup.processed
            failed += cleanup.failed
            const result = await recoverApprovals(eventStore, event, now, notifyApproved)
            processed += result.processed
            failed += result.failed
            continue
          }
          const id = pathname.slice('linq/state/'.length).replace(/\.json$/, '')
          const task = (await state.read(id))?.value
          if (!task) continue
          if (id.startsWith('session/')) {
            if(task.cleanupImage&&!task.deleting)await consumer.cleanupImage(id.slice('session/'.length),task.cleanupImage)
            if (!task.deleting) continue
            await consumer.resumeDeletion(id.slice('session/'.length), task.deletion.operationId)
            processed++
          } else if (!task.done) pending.push({id, task})
        } catch { failed++ }
      }
      pending.sort((a, b) => Number(b.task.kind === 'revoke') - Number(a.task.kind === 'revoke'))
      for (const {id, task} of pending) {
        try { await dispatch(id, task); processed++ } catch { failed++ }
      }
      if (page.hasMore) return {processed, failed, cursor: {phase, after: page.cursor}}
    }
    return {processed, failed}
  }

  async function consume(deliveryId) {
    const entry = await readMessage(deliveryId, storage)
    const message = openMessage(entry.record, key, now())
    if (message.consumed) return 'duplicate'
    const status = await consumer.processMessage(message)
    if (status !== 'deleted') await finish(deliveryId)
    return status
  }
  return {notifyApproved, revoke, drain, consume}
}

export async function drainAll(runtime, limit = 20) {
  const totals = {processed: 0, failed: 0}
  let cursor
  do {
    const batch = await runtime.drain({cursor, limit})
    totals.processed += batch.processed
    totals.failed += batch.failed
    cursor = batch.cursor
  } while (cursor)
  return totals
}
