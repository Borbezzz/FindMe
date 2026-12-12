import {createDeploymentRuntime} from '../lib/linq/deployment.js'
import {drainAll} from '../lib/linq/runtime.js'

// Trusted server runner only. Resume erasures, persisted dispatches and
// pending event approvals. Log aggregate counts only.
try {
  const totals = await drainAll(createDeploymentRuntime())
  process.stdout.write(JSON.stringify(totals) + '\n')
  if (totals.failed) process.exitCode = 1
} catch {
  process.stderr.write('dispatch_unavailable\n')
  process.exitCode = 1
}
