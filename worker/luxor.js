import {readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {validateJob, MODEL, THRESHOLD, isRandomId} from './match.js'

// Luxor's default guest can write to its home directory without elevated access.
const guestHome = '/home/tenki'
const fail = code => { throw new Error(code) }
const within = async (promise, ms, code) => {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(code)), ms)
    })])
  } finally { clearTimeout(timer) }
}

async function defaultClient(env) {
  const {LuxorSandbox} = await import('@luxorai/sandbox')
  return new LuxorSandbox({apiKey: env.LUXOR_API_KEY, timeoutMs: 10000, warningHandler: null})
}

// Server only. Deliberately separate from the pure findCandidates contract.
// The trusted caller supplies an event-scoped consent authorization, never a
// browser's unchecked flag. This function is not exported by a public API route.
export function createLuxorMatcher({env = process.env, createClient = defaultClient, now = Date.now,
  timeoutMs = 60000, cleanupTimeoutMs = 10000} = {}) {
  return async function match(job, authorization) {
    if (env.LUXOR_ENABLED !== 'true' || env.LUXOR_CREDITS_CONFIRMED !== 'true' ||
        env.LUXOR_RETENTION_CONFIRMED !== 'true' || !/^(lx_|tk_)/.test(env.LUXOR_API_KEY || '')) fail('luxor_disabled')
    const input = validateJob(job)
    if (authorization?.consent !== true || authorization.adultsOnly !== true ||
        !isRandomId(authorization.eventId) || !isRandomId(authorization.grantId) ||
        authorization.jobId !== input.jobId || !(authorization.expiresAt > now()) ||
        !Array.isArray(authorization.assetIds) || new Set(authorization.assetIds).size !== new Set(input.assets.map(a => a.id)).size ||
        !input.assets.every(a => authorization.assetIds.includes(a.id))) fail('consent_required')
    const started = now()
    const deadline = Math.min(started + timeoutMs, authorization.expiresAt)
    let client, session, processHandle, bytes, candidates, failure, terminated = false
    const remaining = () => {
      const left = deadline - now()
      if (left <= 0) fail('luxor_timeout')
      return left
    }
    try {
      // Load only executable sources. No models, images, secrets or repo clone.
      const [matcher, runner, scorer] = await Promise.all([
        readFile(new URL('./match.js', import.meta.url), 'utf8'),
        readFile(new URL('./run.mjs', import.meta.url), 'utf8'),
        readFile(new URL('../web/descriptor.js', import.meta.url), 'utf8')
      ])
      client = await within(Promise.resolve(createClient(env)), remaining(), 'luxor_timeout')
      // Get the handle before waiting for readiness so cleanup can always target
      // an admitted session. SDK errors may also carry an admitted handle.
      const pending = client.create({name: input.jobId, cpuCores: 1, memoryMb: 512,
        allowInbound: false, allowOutbound: false, disableTailnet: true,
        disableStorageDefaults: true, volumes: [], storageMounts: [],
        sticky: false, maxDurationMs: timeoutMs, pauseRetentionMs: 1,
        enableOpenCode: false, waitReady: false})
      let abandoned = false
      pending.then(async created => {
        if (abandoned) { try { await created.close() } catch {} }
      }, () => {})
      try { session = await within(pending, remaining(), 'luxor_timeout') }
      catch (error) { abandoned = true; session = error.session; throw error }
      await within(session.waitReady(remaining()), remaining(), 'luxor_timeout')
      await within(session.writeFile(`${guestHome}/descriptor.mjs`, scorer), remaining(), 'luxor_timeout')
      await within(session.writeFile(`${guestHome}/match.mjs`, matcher.replace("'../web/descriptor.js'", "'./descriptor.mjs'")), remaining(), 'luxor_timeout')
      await within(session.writeFile(`${guestHome}/run.mjs`, runner.replace("'./match.js'", "'./match.mjs'")), remaining(), 'luxor_timeout')
      bytes = Buffer.from(JSON.stringify(input))
      // Stdin avoids sensitive argv/env, shell interpolation and payload files.
      processHandle = session.run(['node', `${guestHome}/run.mjs`], {
        stdin: new ReadableStream({start(controller) {controller.enqueue(bytes); controller.close()}}),
        timeoutMs: remaining(), signal: AbortSignal.timeout(remaining()), withSecrets: false
      })
      const result = await within(Promise.resolve(processHandle), remaining(), 'luxor_timeout')
      if (result.exitCode !== 0 || result.timedOut || result.signal || result.stderr?.length || result.stdout?.length > 10000)
        fail('luxor_execution_failed')
      candidates = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(result.stdout))
      const ids = new Set(input.assets.map(a => a.id)), seen = new Set()
      if (!Array.isArray(candidates) || candidates.length > input.assets.length) fail('invalid_candidates')
      let previous = -1
      for (const candidate of candidates) {
        if (!candidate || !ids.has(candidate.id) || seen.has(candidate.id) ||
            typeof candidate.distance !== 'number' || !Number.isFinite(candidate.distance) ||
            candidate.distance < 0 || candidate.distance >= THRESHOLD || candidate.distance < previous)
          fail('invalid_candidates')
        seen.add(candidate.id)
        previous = candidate.distance
      }
      candidates = candidates.map(({id, distance}) => ({id, distance}))
      remaining()
    } catch (error) {
      session ||= error.session
      failure = error.message === 'luxor_timeout' ? 'luxor_timeout' : 'luxor_unavailable'
    } finally {
      bytes?.fill(0)
      for (const vector of [...input.queries, ...input.assets.flatMap(a => a.faces)]) vector.fill(0)
      if (session) {
        try { await within(session.close(), cleanupTimeoutMs, 'cleanup_failed'); terminated = true }
        catch { failure = 'luxor_cleanup_failed' }
      }
      try { await client?.close() } catch { failure ||= 'luxor_unavailable' }
    }
    // Never return partial matches when execution, expiry or termination failed.
    if (failure || !terminated) fail(failure || 'luxor_unavailable')
    if (authorization.expiresAt <= now()) fail('consent_expired')
    return {candidates, proof: {
      provider: 'luxor', jobId: input.jobId, model: MODEL,
      sessionRef: createHash('sha256').update(String(session.id)).digest('hex'),
      queries: input.queries.length, assets: input.assets.length, candidates: candidates.length,
      elapsedMs: Math.max(0, now() - started), terminated: true
    }}
  }
}
