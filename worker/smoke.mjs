import {randomUUID} from 'node:crypto'
import {createLuxorMatcher} from './luxor.js'
import {MODEL} from './match.js'

// Synthetic coordinates only. This command still requires confirmed credits and
// retention configuration; running it can create a billable sandbox.
try {
  const face = x => [x, 0.1, ...Array(126).fill(0)]
  const input = {jobId: randomUUID(), model: MODEL, queries: [face(0)],
    assets: [{id: randomUUID(), faces: [face(0.1)]}, {id: randomUUID(), faces: [face(1)]}]}
  const result = await createLuxorMatcher()(input, {jobId: input.jobId, eventId: randomUUID(), grantId: randomUUID(),
    assetIds: input.assets.map(a => a.id), consent: true, adultsOnly: true, expiresAt: Date.now() + 120000})
  if (result.candidates.length !== 1 || result.candidates[0].id !== input.assets[0].id) throw new Error()
  process.stdout.write(JSON.stringify({...result.proof, fixture: 'synthetic', passed: true}) + '\n')
} catch {
  process.stderr.write('synthetic_smoke_failed\n')
  process.exitCode = 1
}
