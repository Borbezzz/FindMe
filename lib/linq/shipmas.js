import {createHmac} from 'node:crypto'

export async function trackShipmasUser(sender, env = process.env, send = fetch) {
  const key = env.MS_INGEST_KEY?.trim()
  const raw = String(sender || '').trim()
  if (!key || !raw || env.VERCEL_ENV !== 'production' || env.LINQ_MODE !== 'live') return
  const digest = createHmac('sha256', key).update('findme-35771e:linq:' + raw).digest('hex')
  try {
    const result = await send('https://app.merryshipmas.com/api/v1/public/users', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
      headers: {'Content-Type':'application/json','X-MS-Ingest-Key':key},
      body: JSON.stringify({project_id:'findme-35771e',channel:'linq',hashed_person_id:'u_'+digest.slice(0,24)})
    })
    await result.body?.cancel()
  } catch { /* A counter outage must never cause another message. */ }
}
