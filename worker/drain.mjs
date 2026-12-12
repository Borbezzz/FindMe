import {createPreviewRuntime} from '../lib/linq/preview.js'

// Run on the trusted preview server with its environment. This is not a public
// endpoint; A can schedule the same runtime.drain() method on a private runner.
try {
  const runtime = createPreviewRuntime()
  const totals = {processed: 0, failed: 0}
  let cursor
  do {
    const batch = await runtime.drain({cursor})
    totals.processed += batch.processed
    totals.failed += batch.failed
    cursor = batch.cursor
  } while (cursor)
  process.stdout.write(JSON.stringify(totals) + '\n')
  if (totals.failed) process.exitCode = 1
} catch {
  process.stderr.write('dispatch_unavailable\n')
  process.exitCode = 1
}
