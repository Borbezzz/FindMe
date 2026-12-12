// Save these opaque IDs in the same conditional write that removes access.
// Event deletion keeps only this work list until the last acknowledgement.
export function stageCleanup(data, files, grants, through) {
  const pending = data.cleanup ??= {files: [], revocations: []}
  pending.files = [...new Set([...pending.files, ...files])]
  for (const {id} of grants) {
    if (!pending.revocations.some(item => item.grantId === id))
      pending.revocations.push({grantId: id, through})
  }
}

// Both actions are idempotent. An acknowledgement conflict leaves the original
// job available for a subsequent pass without overwriting newer event edits.
export async function recoverCleanup(store, event, revoke) {
  const path = event + '/info'
  const entry = await store.read(path)
  if (!entry) return {processed: 0, failed: 0}
  const data = JSON.parse(entry.data.toString())
  const pending = data.cleanup
  if (!pending) return {processed: 0, failed: 0}
  let processed = 0, failed = 0
  if (pending.files.length) {
    const paths = pending.files.map(id => event + '/' + id)
    try {
      await store.remove(paths)
      for (const file of paths) {
        if (await store.read(file)) throw new Error('cleanup_pending')
      }
      pending.files = []
      processed++
    } catch { failed++ }
  }
  // File storage and Linq can fail independently. Always try both.
  if (revoke) {
    const remaining = []
    for (const item of pending.revocations) {
      try {
        const status = await revoke({eventId: event, ...item})
        if (['queued', 'deleted', 'duplicate', 'cancelled'].includes(status)) {
          processed++
          continue
        }
      } catch { /* No durable receipt yet. */ }
      remaining.push(item)
      failed++
    }
    pending.revocations = remaining
  }
  if (!pending.files.length && !pending.revocations.length) delete data.cleanup
  if (data.deleted && !data.cleanup) {
    await store.remove([path], entry.tag)
    if (await store.read(path)) throw new Error('cleanup_pending')
  } else if (processed) {
    await store.write(path, JSON.stringify(data), entry.tag)
  }
  return {processed, failed}
}

// Hosted albums can exist without a Linq runtime. This mode deliberately
// leaves revocations pending for the authenticated preview drain.
export async function drainEventFiles(store, list) {
  let cursor, processed = 0, failed = 0
  do {
    const page = await list({cursor, limit: 100, abortSignal: AbortSignal.timeout(6000)})
    for (const {pathname} of page.blobs) {
      const event = /^([a-f0-9]{48})\/info$/.exec(pathname)?.[1]
      if (!event) continue
      try {
        const batch = await recoverCleanup(store, event)
        processed += batch.processed
        failed += batch.failed
      } catch { failed++ }
    }
    cursor = page.hasMore ? page.cursor : undefined
  } while (cursor)
  return {processed, failed}
}
