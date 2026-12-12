import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import {findCandidates, MODEL, THRESHOLD, validateJob} from '../worker/match.js'
import {createLuxorMatcher} from '../worker/luxor.js'

// Deliberately artificial coordinates, never extracted biometric measurements.
const vector = (x = 0) => [x, 0.1, ...Array(126).fill(0)]
const asset = (...xs) => ({id: randomUUID(), faces: xs.map(vector)})
const job = (assets = [asset(0.1)]) => ({jobId: randomUUID(), model: MODEL, queries: [vector()], assets})

test('strict Euclidean threshold, best face per photo, unique IDs and ascending distances', async () => {
  const a = asset(0.5, 0.2), b = asset(0.1), edge = asset(THRESHOLD), empty = asset()
  const input = job([a, b, edge, empty, {...a, faces: [vector(0.05)]}])
  assert.deepEqual(await findCandidates(input), [{id: a.id, distance: 0.05}, {id: b.id, distance: 0.1}])
  assert.equal(input.assets[0].faces[0][0], 0.5)
  const unnormalised = job([asset(2)])
  unnormalised.queries = [vector(1)]
  assert.deepEqual(await findCandidates(unnormalised), [])
})

test('two consistent references use their mean distance to the same face', async () => {
  const decoy = asset(-0.4, 0.8), actual = asset(0.2)
  const input = {...job([decoy, actual]), queries: [vector(), vector(0.4)]}
  assert.deepEqual(await findCandidates(input), [{id: actual.id, distance: 0.2}])
  await assert.rejects(findCandidates({...input, queries: [vector(), vector(0.51)]}), /inconsistent_references/)
})

test('rejects invalid models, nonrandom IDs, malformed dimensions, sparse and nonfinite vectors, and excessive jobs', async () => {
  const valid = job()
  const changes = [
    {model: 'different-model'}, {jobId: 'guest-name'}, {queries: []},
    {queries: [Array(128)]}, {queries: [Array(127).fill(0)]}, {queries: [Array(128).fill(NaN)]},
    {queries: [Array(128).fill(Infinity)]}, {queries: [Array(128).fill('0')]},
    {queries: [vector(), vector(), vector()]}, {assets: Array(31).fill(asset(0))},
    {assets: [{id: 'person-name', faces: [vector()]}]}, {assets: [null]},
    {assets: [{...asset(), faces: [Array(128)]}]}, {assets: [{...asset(), faces: Array(101).fill(vector())}]}
  ]
  for (const patch of changes) await assert.rejects(findCandidates({...valid, ...patch}), /invalid_match_job/)
  assert.deepEqual(await findCandidates(job([])), [])
  assert.deepEqual(Object.keys(validateJob({...valid, jpeg: 'must-not-travel'})), ['jobId', 'model', 'queries', 'assets'])
})

async function runChild(payload) {
  const child = spawn(process.execPath, ['worker/run.mjs'], {cwd: new URL('..', import.meta.url), stdio: ['pipe', 'pipe', 'pipe']})
  let stdout = '', stderr = ''
  child.stdout.on('data', b => {stdout += b})
  child.stderr.on('data', b => {stderr += b})
  child.stdin.end(payload)
  const code = await new Promise((resolve, reject) => {child.on('close', resolve); child.on('error', reject)})
  return {code, stdout, stderr}
}

test('actual worker process accepts stdin and emits only candidates or a coarse failure', async () => {
  const input = job()
  const good = await runChild(JSON.stringify(input))
  assert.equal(good.code, 0)
  assert.deepEqual(JSON.parse(good.stdout), await findCandidates(input))
  assert.equal(good.stderr, '')
  const bad = await runChild('{"private":"not-json')
  assert.equal(bad.code, 1)
  assert.equal(bad.stdout, '')
  assert.equal(bad.stderr, 'match_failed')
})

function sandboxFixture() {
  const input = job(), time = Date.now(), calls = []
  const authorization = {consent: true, adultsOnly: true, eventId: randomUUID(), grantId: randomUUID(),
    jobId: input.jobId, assetIds: input.assets.map(a => a.id), expiresAt: time + 300000}
  const env = {LUXOR_ENABLED: 'true', LUXOR_CREDITS_CONFIRMED: 'true', LUXOR_RETENTION_CONFIRMED: 'true', LUXOR_API_KEY: 'lx_synthetic'}
  const flags = {closeFails: false, runHangs: false, malformed: false, createFailsWithSession: false, timedOut: false}
  const session = {
    id: randomUUID(),
    async waitReady() {calls.push('ready')},
    async writeFile(path, data) {calls.push(['file', path]); assert.equal(data.includes(input.jobId), false)},
    run(argv, options) {
      calls.push(['run', argv])
      assert.deepEqual(argv, ['node', '/home/tenki/run.mjs'])
      assert.equal(options.withSecrets, false)
      assert.ok(options.signal instanceof AbortSignal)
      if (flags.runHangs) return new Promise(() => {})
      return (async () => {
        const parsed = await new Response(options.stdin).json()
        assert.deepEqual(parsed, input)
        const candidates = flags.malformed ? [{id: randomUUID(), distance: 0.1}] : await findCandidates(parsed)
        return {exitCode: 0, stdout: Buffer.from(JSON.stringify(candidates)), stderr: Buffer.alloc(0), timedOut: flags.timedOut}
      })()
    },
    async close() {calls.push('terminated'); if (flags.closeFails) throw new Error('provider-private-details')}
  }
  const client = {
    async create(options) {
      calls.push('create')
      assert.equal(options.allowInbound, false)
      assert.equal(options.allowOutbound, false)
      assert.equal(options.disableStorageDefaults, true)
      assert.equal(options.disableTailnet, true)
      assert.equal(options.sticky, false)
      assert.equal(options.waitReady, false)
      assert.equal(options.pauseRetentionMs, 1)
      assert.deepEqual(options.volumes, [])
      if (flags.createFailsWithSession) throw Object.assign(new Error('private error'), {session})
      return session
    },
    close() { calls.push('client_closed') }
  }
  const make = options => createLuxorMatcher({env, createClient: async () => client, ...options})
  return {input, authorization, env, flags, calls, make, session}
}

test('Luxor is gated by explicit consent, adult scope, credits, retention and opt-in configuration', async () => {
  for (const variable of ['LUXOR_ENABLED', 'LUXOR_CREDITS_CONFIRMED', 'LUXOR_RETENTION_CONFIRMED', 'LUXOR_API_KEY']) {
    const f = sandboxFixture()
    delete f.env[variable]
    await assert.rejects(f.make()(f.input, f.authorization), /luxor_disabled/)
    assert.deepEqual(f.calls, [])
  }
  for (const patch of [{consent: false}, {adultsOnly: false}, {jobId: randomUUID()},
    {assetIds: [randomUUID()]}, {expiresAt: 0}, {eventId: 'event-name'}]) {
    const f = sandboxFixture()
    await assert.rejects(f.make()(f.input, {...f.authorization, ...patch}), /consent_required/)
    assert.deepEqual(f.calls, [])
  }
})

test('Luxor transfers only descriptors over stdin and returns a redacted receipt after termination', async () => {
  const f = sandboxFixture(), result = await f.make()(f.input, f.authorization)
  assert.deepEqual(result.candidates, await findCandidates(f.input))
  assert.equal(result.proof.terminated, true)
  assert.equal(result.proof.assets, 1)
  assert.deepEqual(f.calls.filter(call => call[0] === 'file').map(call => call[1]),
    ['/home/tenki/descriptor.mjs', '/home/tenki/match.mjs', '/home/tenki/run.mjs'])
  assert.deepEqual(f.calls.slice(-2), ['terminated', 'client_closed'])
  for (const privateValue of [f.input.assets[0].id, f.authorization.eventId, f.authorization.grantId, f.env.LUXOR_API_KEY])
    assert.equal(JSON.stringify(result.proof).includes(privateValue), false)
  assert.equal(f.input.assets[0].faces[0][0], 0.1, 'caller data is not mutated')
})

test('Luxor failure, malformed results and timed-out executions never release candidates', async () => {
  for (const flag of ['malformed', 'timedOut', 'createFailsWithSession']) {
    const f = sandboxFixture()
    f.flags[flag] = true
    await assert.rejects(f.make()(f.input, f.authorization), /^Error: luxor_unavailable$/)
    assert.ok(f.calls.includes('terminated'))
  }
  const f = sandboxFixture()
  f.flags.closeFails = true
  await assert.rejects(f.make()(f.input, f.authorization), /^Error: luxor_cleanup_failed$/)
})

test('Luxor hard timeout terminates the sandbox and fails closed', async () => {
  const f = sandboxFixture()
  f.flags.runHangs = true
  await assert.rejects(f.make({timeoutMs: 50})(f.input, f.authorization), /luxor_timeout/)
  assert.ok(f.calls.includes('terminated'))
})
