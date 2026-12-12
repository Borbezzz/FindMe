import {createDeploymentRuntime} from '../lib/linq/deployment.js'
import {drainAll} from '../lib/linq/runtime.js'
import {list} from '@vercel/blob'
import {store} from '../lib/event-store.js'
import {drainEventFiles} from '../lib/event-cleanup.js'

// Only a trusted server can dispatch messages. A storage-only pass can
// retry file removal independently. Log aggregate counts only.
try {
  const totals = process.argv.includes('--files-only')
    ? await drainEventFiles(store, list)
    : await drainAll(createDeploymentRuntime())
  process.stdout.write(JSON.stringify(totals) + '\n')
  if (totals.failed) process.exitCode = 1
} catch {
  process.stderr.write('dispatch_unavailable\n')
  process.exitCode = 1
}
