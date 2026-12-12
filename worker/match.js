import {model as MODEL, cutoff as THRESHOLD, selfiePairCutoff, rank, distance} from '../web/descriptor.js'
export {MODEL, THRESHOLD, distance}
// Pure descriptor comparison. The caller must establish event scope and consent
// before calling this module; it does not establish identity or approve delivery.
export const MAX_FACES = 100
const randomId = value => typeof value === 'string' &&
  /^(?:[a-f0-9]{48}|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/i.test(value)
export const isRandomId = randomId

function vector(value) {
  return Array.isArray(value) && value.length === 128 &&
    Array.from(value).every(n => typeof n === 'number' && Number.isFinite(n))
}

export function validateJob(input) {
  if (!input || !randomId(input.jobId) || input.model !== MODEL ||
      !Array.isArray(input.queries) || input.queries.length < 1 || input.queries.length > 2 ||
      !Array.from(input.queries).every(vector) || !Array.isArray(input.assets) || input.assets.length > 30)
    throw new Error('invalid_match_job')
  let faces = 0
  for (const asset of input.assets) {
    if (!asset || !randomId(asset.id) || !Array.isArray(asset.faces) ||
        !Array.from(asset.faces).every(vector)) throw new Error('invalid_match_job')
    faces += asset.faces.length
    if (asset.faces.length > MAX_FACES || faces > 30 * MAX_FACES) throw new Error('invalid_match_job')
  }
  if (input.queries.length === 2 && !(distance(...input.queries) < selfiePairCutoff))
    throw new Error('inconsistent_references')
  // Project the wire contract. Never forward extra fields (images, names, links).
  return {jobId: input.jobId, model: MODEL, queries: input.queries.map(q => [...q]),
    assets: input.assets.map(a => ({id: a.id, faces: a.faces.map(f => [...f])}))}
}

export async function findCandidates(input) {
  const job = validateJob(input)
  try { return rank(job) }
  catch { throw new Error('invalid_match_job') }
}
