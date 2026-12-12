import {receiveImage, instructions, steps, ready, joinFirst, expired, searchStatus, submitted} from './direct.js'
import {legacyPageSize,maxUrlPhotos} from './attachments.js'
import {albumLimit} from '../../web/photo-index.js'
import {randomUUID} from 'node:crypto'
import {digest, update} from './store.js'
import {RETENTION_MS} from './webhook.js'
import {isRandomId} from '../../worker/match.js'

const TEN_MINUTES = 600000
const LEASE_MS = 30000
const methods = ['redeemGuest', 'cameraLink', 'getGrant', 'cancelScope', 'getApproval']
const unavailable = () => { throw new Error('guest_unavailable') }

// A later opt-in cannot revive work from an earlier consent period.
function mayNotify(session, approvalId, late, approvedAt) {
  if (!late && (!session.firstApproval || session.firstApproval === approvalId)) return true
  return session.alerts && (approvedAt == null || approvedAt >= (session.alertsSince || 0))
}

export function command(parts) {
  const lines = parts.filter(p => p.type === 'text').map(p => p.value.trim())
  // A safety command wins even when accompanied by media or another text part.
  if (lines.some(s => /^DELETE$/i.test(s))) return {kind: 'delete'}
  if (lines.some(s => /^(STOP|UNSUBSCRIBE|CANCEL|END|QUIT)$/i.test(s))) return {kind: 'stop'}
  if (parts.some(p => p.type === 'media')) return {kind: 'attachment'}
  const text = lines.join(' ').trim()
  const join = /^JOIN\s+(\S{1,512})$/i.exec(text)
  if (join) {
    let valid = /^[a-f0-9]{48}\.[a-f0-9]{48}$/.test(join[1])
    try {
      const url = new URL(join[1]), params = new URLSearchParams(url.hash.slice(1))
      valid ||= url.protocol === 'https:' && !url.username && !url.password && !url.search &&
        url.pathname === '/event.html' && /^[a-f0-9]{48}$/.test(params.get('event')) &&
        /^[a-f0-9]{48}$/.test(params.get('secret'))
    } catch {}
    if (valid) return {kind: 'join', invitation: join[1]}
  }
  const consent=/^I AGREE\s+([^\r\n]{1,60})$/iu.exec(text)
  if (consent && parts.length === 1) {
    const names = consent[1].trim().split(/\s+/u)
    if (names.length >= 2 && names.every(name => /\p{L}/u.test(name)))
      return {kind:'consent',label:names.join(' ')}
  }
  if (/^I AGREE(?:\s|$)/i.test(text)) return {kind:'name'}
  const more = /^MORE\s+([1-9]\d{0,2})$/i.exec(text)
  if (more && Number(more[1]) >= 2) return {kind:'more', page:Number(more[1])}
  if (/^ALERTS\s+ON$/i.test(text)) return {kind: 'on'}
  if (/^ALERTS\s+OFF$/i.test(text)) return {kind: 'off'}
  return {kind: 'help'}
}

export function createConsumer({store, bridge, client, key, origin, now = Date.now,
  purgeInbox = async () => {}, finishDeletion = async () => {},
  recognise = async bytes=>(await import('./face.js')).readFace(bytes)}) {
  if (!methods.every(m => typeof bridge?.[m] === 'function')) throw new Error('bridge_unconfigured')
  const authority = bridge
  bridge = Object.fromEntries((typeof authority.capture==='function'?[...methods,'capture']:methods).map(name => [name, async args => {
    try { return await authority[name](args) }
    catch (error) {
      if (error.message === 'Guest access unavailable') unavailable()
      throw error
    }
  }]))
  const base = new URL(origin)
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash)
    throw new Error('invalid_private_origin')
  const welcome = instructions(base.origin)
  const testWelcome = instructions(base.origin, true)
  const grantKey = grant => `grant/${digest(key, 'grant', `${grant.eventId}:${grant.grantId}`)}`
  const sessionKey = scope => `session/${scope}`
  const load = async scope => (await store.read(sessionKey(scope)))?.value
  const link = (value, limit) => {
    let url
    try { url = new URL(value?.url) } catch { unavailable() }
    if (url.origin !== base.origin || url.username || url.password || url.search || !url.hash ||
        !Number.isFinite(value.expiresAt) || value.expiresAt <= now() || value.expiresAt > limit) unavailable()
    return {url: url.href, expiresAt: value.expiresAt}
  }
  const validGrant = grant => {
    if (!grant || !isRandomId(grant.eventId) || !isRandomId(grant.grantId) ||
        !Number.isFinite(grant.expiresAt) || grant.expiresAt <= now() || grant.expiresAt > now() + RETENTION_MS) unavailable()
    return {eventId: grant.eventId, grantId: grant.grantId, expiresAt: grant.expiresAt}
  }
  const active = async (scope, epoch, grant) => {
    const session = await load(scope)
    if (!session || session.epoch !== epoch || session.blocked || session.deleting ||
        (grant && (session.grant?.grantId !== grant.grantId || session.grant?.eventId !== grant.eventId || grant.expiresAt <= now()))) unavailable()
    if (grant) {
      const status = await bridge.getGrant(grant)
      if (status?.eventId !== grant.eventId || status.grantId !== grant.grantId || !(status.expiresAt > now())) unavailable()
      const latest = await load(scope)
      if (!latest || latest.epoch !== epoch || latest.blocked || latest.deleting) unavailable()
    }
    return session
  }

  // Retry old, unsent templates with the current wording. Never rebuild the
  // action, extend expiry, replace media or change the operation ID.
  function resume(plan) {
    const {text}=plan
    if (plan.approval) {
      if (!/approved|after approval/i.test(text)) return plan
      return {...plan,text:text.replace(/^The host approved /,'FindMe found ')
        .replace('10 minutes after approval','10 minutes after the first batch')}
    }
    if (text.includes('Your host checks photos') || text.includes('after your organiser approves'))
      return {...plan,text:welcome}
    if (/^We received your request.*approved photos/.test(text) ||
        (text.startsWith('Selfie received!') && text.includes('Allow about 1 minute')))
      return {...plan,text:submitted}
    if (text.startsWith('Late approved-photo alerts')) return {...plan,text:text.replace('Late approved-photo','New photo')}
    return plan
  }

  // The durable operation claim and saved outbox survive retries/restarts.
  // Reuse the Linq and event operation IDs if we crash after a send or an event update.
  async function work(id, scope, build) {
    const opKey = `operation/${id}`, owner = randomUUID()
    const claimed = await update(store, opKey, op => {
      if (op?.done) return undefined
      if (op?.leaseUntil > now()) throw new Error('consumer_busy')
      return {...op, scope, owner, leaseUntil: now() + LEASE_MS}
    })
    if (claimed.done) return 'duplicate'
    const save = mutate => update(store, opKey, op => {
      if (op?.owner !== owner || op.leaseUntil <= now()) throw new Error('claim_lost')
      return mutate(op)
    })
    try {
      let plan = claimed.plan ? resume(claimed.plan) : await build()
      while (plan) {
        // Only the fixed introductions may link to the public messaging terms.
        if (/https?:\/\//i.test(plan.text) && plan.text !== welcome && plan.text !== testWelcome) unavailable()
        // Persist each batch before sending. A retry resumes at the last saved
        // offset and reuses its provider key even if the response was lost.
        await save(op => ({...op, plan, leaseUntil:now()+LEASE_MS}))
        const check = async () => {
          const op = (await store.read(opKey))?.value
          if (op?.owner !== owner || op.leaseUntil <= now() || plan.expiresAt <= now()) unavailable()
          const session = await active(scope, plan.epoch, plan.grant)
          if (plan.confirm && session.consent?.op !== id) unavailable()
          if (plan.approval) {
            if (!mayNotify(session, plan.approval.approvalId, plan.late, plan.approvedAt)) unavailable()
            const release = await approved(plan.approval, plan.grant)
            if (release.url !== plan.url || release.count !== plan.count || release.expiresAt !== plan.expiresAt || JSON.stringify(release.media)!==JSON.stringify(plan.media)) unavailable()
          }
          // STOP may arrive while either remote authority check is pending.
          const latest = await load(scope)
          const claim = (await store.read(opKey))?.value
          if (!latest || latest.epoch !== plan.epoch || latest.blocked || latest.deleting ||
              claim?.owner !== owner || claim.leaseUntil <= now() || plan.expiresAt <= now() ||
              (plan.confirm && latest.consent?.op !== id) ||
              (plan.alertCommand && latest.alertCommand !== plan.alertCommand) ||
              (plan.approval && !mayNotify(latest, plan.approval.approvalId, plan.late, plan.approvedAt))) unavailable()
          return latest
        }
        const session = await check()
        const offset = plan.approval?.offset ?? 0
        const automaticBatches = plan.approval?.limit === maxUrlPhotos
        const operationId = automaticBatches && offset ? digest(key,'batch',id+':'+offset) : id
        await client.sendPrivate({chatId: session.chatId, senderHash: session.senderHash,
          operationId, text: plan.text, media:plan.media, beforeSend: check})
        if (plan.confirm) {
          const confirmedAt = now()
          await update(store, sessionKey(scope), s => {
            if (s?.epoch !== plan.epoch || s.consent?.op !== id || s.consent.confirmedAt) return undefined
            return {...s, consent:{...s.consent, confirmedAt:Math.max(confirmedAt,s.consent.at)}}
          })
        }
        if (!automaticBatches || !plan.media?.length || offset+plan.media.length >= plan.count) break
        const approval = {...plan.approval,offset:offset+plan.media.length}
        const next = await approved(approval,plan.grant)
        if (!next.media?.length || next.url!==plan.url || next.count!==plan.count ||
            next.expiresAt!==plan.expiresAt || next.approvedAt!==plan.approvedAt) unavailable()
        plan = {...plan,approval,media:next.media,text:deliveryText(next,approval)}
      }
      await save(() => ({scope, done: true}))
      return plan ? 'sent' : 'processed'
    } catch (error) {
      // A stopped/revoked/expired outbox is terminal. Other failures are retryable.
      await update(store, opKey, op => {
        if (op?.owner !== owner || op.leaseUntil <= now()) return undefined
        return error.message === 'guest_unavailable' ? {scope, done: true} : {...op, owner: null, leaseUntil: 0}
      })
      if (error.message === 'guest_unavailable') return 'cancelled'
      throw new Error('consumer_unavailable')
    }
  }

  async function approved(ids, grant) {
    const result = await bridge.getApproval(ids)
    const automatic=result?.automatic===true&&result.hostVerified===false
    const noMatch=automatic&&result.noMatch===true&&result.count===0&&!result.media
    if (!result || result.approved !== true || (!automatic&&result.hostVerified!==true) ||
        result.eventId !== ids.eventId || result.grantId !== ids.grantId || result.approvalId !== ids.approvalId ||
        !Number.isInteger(result.count) || (!noMatch&&result.count<1) || result.count > albumLimit) unavailable()
    const media=result.media
    const expected=Math.min(ids.limit??legacyPageSize,result.count-(ids.offset??0))
    if(media&&(!Array.isArray(media)||!media.length||media.length!==expected||new Set(media).size!==media.length||media.some(u=>
      typeof u!=='string'||!u.startsWith(base.origin+'/api/event?photo=')||!/^([a-f0-9]{48}\.){4}[a-f0-9]{48}$/.test(u.split('?photo=')[1]))))unavailable()
    return {...link(result, Math.min(grant.expiresAt, now() + 3600000)), count: result.count,media,automatic,noMatch,
      approvedAt: result.approvedAt}
  }

  // The encrypted session is also the durable cleanup job. A delivery retry and
  // the private drain can both finish it without replaying the guest workflow.
  async function resumeDeletion(scope, id) {
    const state = await load(scope)
    if (!state?.deleting || state.deletion?.operationId !== id) return 'duplicate'
    const {through, deliveryId, expiresAt} = state.deletion
    if(state.cleanupImage)await client.attachments.remove(state.cleanupImage)
    const result = await bridge.cancelScope({scope, through, operationId: id, erase: true, target: state.grant})
    if (result?.revoked !== true || result.erased !== true) throw new Error('deletion_pending')
    const owns = current => current?.deleting && current.epoch === state.epoch && current.deletion?.operationId === id
    if (!owns(await load(scope))) return 'duplicate'
    const trigger = expiresAt > now() ? deliveryId : undefined
    await purgeInbox({chatId: state.chatId, senderHash: state.senderHash, through, excludeDeliveryId: trigger})
    for (const operation of state.operations || [])
      await update(store, `operation/${operation}`, () => ({scope, done: true}))
    if (state.grant) await update(store, grantKey(state.grant), () => ({revoked: true}))
    // Keep the session job until the final inbox write succeeds. A crash
    // between this write and compaction is recoverable by the session drain.
    if (trigger) await finishDeletion(trigger)
    const final = await update(store, sessionKey(scope), current => {
      if (!owns(current)) return undefined
      return {epoch: current.epoch, cutoff: current.cutoff, blocked: true, alerts: false,
        deleting: false, controls: current.controls, operations: []}
    })
    return final?.epoch === state.epoch && !final.deleting ? 'deleted' : 'duplicate'
  }

  async function stop(message, scope, id, erase, target) {
    const state = await update(store, sessionKey(scope), old => {
      const s = old || {epoch: 0, cutoff: 0, operations: []}
      if (s.deleting || s.controls?.includes(id)) return undefined
      if (target && (s.grant?.eventId !== target.eventId || s.grant.grantId !== target.grantId)) return undefined
      // Compare controls with the accepted JOIN, never with callback time or
      // unrelated messages. DELETE can upgrade a STOP in this same session.
      if (message.createdAt < (s.joinedAt || 0)) return undefined
      if (message.createdAt < s.cutoff && !(erase && s.stop)) return undefined
      const cutoff = Math.max(s.cutoff, message.createdAt)
      const control = {through: cutoff, operationId: id}
      return {...s, chatId: message.chatId, senderHash: message.senderHash,
        epoch: s.epoch + 1, cutoff, consent:undefined, blocked: true, alerts: false, deleting: erase,
        deletion: erase ? {...control, deliveryId: message.deliveryId, expiresAt: message.createdAt + RETENTION_MS} : undefined,
        stop: erase ? undefined : control,
        controls: [...(s.controls || []).slice(-255), id]}
    })
    if (erase && state?.deletion?.operationId === id) return resumeDeletion(scope, id)
    if (erase || state?.stop?.operationId !== id) return state?.controls?.includes(id) ? 'duplicate' : 'cancelled'
    if(state.cleanupImage)await cleanupImage(scope,state.cleanupImage)
    const result = await bridge.cancelScope({scope, ...state.stop, erase: false})
    if (result?.revoked !== true) throw new Error('cancellation_pending')
    return 'stopped'
  }

  async function cleanupImage(scope,attachment){
    await client.attachments.remove(attachment)
    await update(store,sessionKey(scope),s=>s?.cleanupImage===attachment?{...s,cleanupImage:undefined}:undefined)
  }
  async function processMessage(message) {
    if (!message || !/^[a-f0-9]{64}$/.test(message.senderHash) ||
        !/^[a-zA-Z0-9_-]{1,200}$/.test(message.chatId) || !/^[a-zA-Z0-9_-]{1,200}$/.test(message.messageId) ||
        !Number.isFinite(message.createdAt) || message.createdAt + RETENTION_MS <= now() ||
        message.createdAt > now() + 300000 || !Array.isArray(message.parts)) throw new Error('invalid_message')
    const scope = digest(key, 'scope', `${message.chatId}\0${message.senderHash}`)
    const id = digest(key, 'message', `${message.chatId}\0${message.messageId}`)
    const cmd = command(message.parts)
    if (cmd.kind === 'stop' || cmd.kind === 'delete') return stop(message, scope, id, cmd.kind === 'delete')
    const current = await update(store, sessionKey(scope), old => {
      const s = old || {epoch: 0, cutoff: 0, alerts: false, blocked: false, operations: []}
      if (s.deleting || message.createdAt <= s.cutoff) return undefined
      const operations = s.operations || []
      if (!operations.includes(id) && operations.length >= 256) throw new Error('session_limit')
      return {...s, chatId: message.chatId, senderHash: message.senderHash,
        operations: operations.includes(id) ? operations : [...operations, id]}
    })
    if (!current || current.deleting || message.createdAt <= current.cutoff) return 'cancelled'
    return work(id, scope, async () => {
      let session = await load(scope)
      if (session.deleting || message.createdAt <= session.cutoff) unavailable()
      const epoch = session.epoch
      let grant = session.grant
      if (cmd.kind === 'join') {
        const previous = grant && await bridge.getGrant(grant)
        const redeemed = validGrant(await bridge.redeemGuest({invitation: cmd.invitation, scope,
          senderHash: message.senderHash, operationId: id, issuedAt: message.createdAt}))
        if (previous && (previous.eventId !== redeemed.eventId || previous.grantId !== redeemed.grantId)) unavailable()
        session = await update(store, sessionKey(scope), s => {
          if (s?.epoch !== epoch || s.deleting || message.createdAt <= s.cutoff) unavailable()
          if (s.grant && s.grant.grantId !== grant?.grantId && s.grant.grantId !== redeemed.grantId) unavailable()
          return {...s, grant: redeemed, blocked: false,
            ...(s.grant?.grantId !== redeemed.grantId
              ? {joinedAt: message.createdAt, consent:undefined, stop: undefined, alerts: false, firstApproval: null, lastRelease: null,
                alertChangedAt: undefined, alertCommand: undefined, alertsSince: undefined} : {})}
        })
        grant = session.grant
        await update(store, grantKey(grant), mapping => {
          if (mapping && mapping.scope !== scope) unavailable()
          return {scope}
        })
        await active(scope, epoch, grant)
        if (session.consent?.outcome === 'submitted')
          return {epoch,grant,expiresAt:grant.expiresAt,text:searchStatus(session)}
        const camera=await bridge.cameraLink({...grant, operationId: id, chatOnly:true,
          expiresAt: Math.min(grant.expiresAt, now() + TEN_MINUTES)})
        if (!Number.isFinite(camera?.expiresAt) || camera.expiresAt <= now() ||
            camera.expiresAt > Math.min(grant.expiresAt,now()+TEN_MINUTES)) unavailable()
        await update(store,sessionKey(scope),s=>{
          if(s?.epoch!==epoch||s.blocked||s.grant?.grantId!==grant.grantId)unavailable()
          if (s.cleanupImage || s.consent?.at >= message.createdAt) unavailable()
          return {...s,cameraUntil:camera.expiresAt,consent:undefined}
        })
        return {epoch,grant,expiresAt:camera.expiresAt,text:camera.testOnly ? testWelcome : welcome}
      }
      const verify=()=>active(scope,epoch,grant)
      const mutate=fn=>update(store,sessionKey(scope),s=>{
        if(!s||s.epoch!==epoch||s.deleting||s.blocked||!grant||s.grant?.grantId!==grant.grantId)unavailable()
        return fn(s)
      })
      const reply = text => ({epoch, grant, expiresAt: Math.min(now()+TEN_MINUTES,grant?.expiresAt ?? Infinity),text})
      if (cmd.kind === 'more') {
        const last = session.lastRelease
        // Honour the prompt in older conversations without duplicating a new delivery.
        if (last?.approval?.limit === maxUrlPhotos) return reply('FindMe sends every match automatically. No need to reply MORE.')
        const offset=(cmd.page-1)*legacyPageSize
        if (!last || !grant || offset >= last.count) return reply('There are no more photos to send.')
        const approval = {...last.approval, offset}
        const release = await approved(approval,grant)
        if (!release.media?.length) return reply('Photo delivery has expired.\n\nPlease contact your organiser.')
        return {epoch,grant,approval,late:last.late,...release,text:deliveryText(release,approval)}
      }
      if (cmd.kind === 'name' || cmd.kind === 'consent' || cmd.kind === 'help') {
        if (!grant || !session.cameraUntil) return reply(joinFirst)
        if (session.consent?.outcome === 'submitted') return reply(searchStatus(session))
        if (session.cameraUntil <= now()) return reply(expired)
        if (cmd.kind === 'name') return reply('Please include both names.\n\n' + steps)
        if (cmd.kind === 'help') return reply(welcome)
      }
      if(cmd.kind==='consent'){
        if(!grant||!bridge.capture)unavailable()
        await verify()
        await bridge.capture({...grant,operationId:id})
        await mutate(s=>{
          if(message.createdAt<=s.joinedAt||s.cameraUntil<=now()||!s.cameraUntil||s.cleanupImage||
             (s.consent?.at>=message.createdAt&&s.consent.op!==id))unavailable()
          if(s.consent?.op===id)return s
          return {...s,consent:{grant:grant.grantId,label:cmd.label,op:id,at:message.createdAt,until:s.cameraUntil}}
        })
        return {epoch,grant,expiresAt:session.cameraUntil,confirm:true,text:ready}
      }
      const preference = cmd.kind === 'on' || cmd.kind === 'off'
      if (preference) {
        if (!grant) unavailable()
        const enable = cmd.kind === 'on'
        if (enable) await active(scope, epoch, grant)
        session = await update(store, sessionKey(scope), s => {
          if (s?.epoch !== epoch || s.deleting || s.blocked || message.createdAt <= s.cutoff ||
              s.grant?.grantId !== grant.grantId || s.grant.eventId !== grant.eventId ||
              message.createdAt < (s.joinedAt || 0) || message.createdAt < (s.alertChangedAt || 0)) unavailable()
          // OFF wins a timestamp tie regardless of callback order.
          if (message.createdAt === s.alertChangedAt && enable && !s.alerts) unavailable()
          const since = s.alerts ? s.alertsSince : message.createdAt
          return {...s, alerts: enable, alertChangedAt: message.createdAt, alertCommand: id,
            alertsSince: enable ? since : undefined}
        })
      }
      await active(scope, epoch, grant)
      let text
      if (cmd.kind === 'attachment') {
        text = await receiveImage({message,id,grant,session,now,client,mutate,verify,capture:bridge.capture,recognise})
      } else if (cmd.kind === 'on') text = 'New photo alerts are on for this event.\n\nReply ALERTS OFF to turn them off.'
      else if (cmd.kind === 'off') text = 'New photo alerts are off.'
      else text = joinFirst
      return {epoch, grant, expiresAt: Math.min(now() + TEN_MINUTES, grant?.expiresAt ?? Infinity), text,
        ...(preference ? {alertCommand: id} : {})}
    })
  }

  async function notifyApproved({eventId, grantId, approvalId, late = false}) {
    if (![eventId, grantId, approvalId].every(isRandomId) || typeof late !== 'boolean') throw new Error('invalid_notification')
    const mapping = (await store.read(grantKey({eventId, grantId})))?.value
    if (!mapping?.scope || mapping.revoked) return 'cancelled'
    const {scope} = mapping
    const id = digest(key, 'approval', `${eventId}:${grantId}:${approvalId}`)
    return work(id, scope, async () => {
      let session = await load(scope)
      const epoch = session?.epoch, grant = session?.grant
      if (!grant || grant.eventId !== eventId || grant.grantId !== grantId) unavailable()
      await active(scope, epoch, grant)
      if (!mayNotify(session, approvalId, late)) unavailable()
      const approval = {eventId, grantId, approvalId, limit:maxUrlPhotos, offset:0}
      const release = await approved(approval, grant)
      session = await update(store, sessionKey(scope), s => {
        if (s?.epoch !== epoch || s.blocked || s.deleting) unavailable()
        if (!mayNotify(s, approvalId, late, release.approvedAt)) unavailable()
        if (!s.operations.includes(id) && s.operations.length >= 256) throw new Error('session_limit')
        return {...s, firstApproval: s.firstApproval || approvalId,
          lastRelease: {approval,late,count:release.count},
          operations: s.operations.includes(id) ? s.operations : [...s.operations, id]}
      })
      return {epoch, grant, approval, late, ...release,
        text: deliveryText(release,approval)}
    })
  }

  function deliveryText(release,{offset,limit}) {
    const count = release.count
    if(release.noMatch)return 'No matches found.\n\nTo try a clearer selfie, reply DELETE. Then send the JOIN message again.'
    const status = `${release.automatic?'FindMe matched':'FindMe found'} ${count} photo${count === 1 ? '' : 's'}.`
    const end = offset + (release.media?.length ?? 0)
    let detail = ''
    if (!release.media?.length) detail = 'Ask your organiser for your photos.'
    else if (limit===maxUrlPhotos && count>maxUrlPhotos) {
      detail = end===offset+1 ? `Photo ${end} of ${count}.` : `Photos ${offset+1}–${end} of ${count}.`
    } else if (end<count) {
      detail = `Reply MORE ${end/legacyPageSize+1} for the next photos within 10 minutes of the first batch.`
    }
    return [offset ? '' : status, detail, 'STOP to end messages. DELETE to withdraw.'].filter(Boolean).join('\n\n')
  }

  async function revoke({eventId, grantId, through = now()}) {
    if (![eventId, grantId].every(isRandomId)) throw new Error('invalid_revocation')
    const mapping = (await store.read(grantKey({eventId, grantId})))?.value
    if (!mapping?.scope || mapping.revoked) return 'cancelled'
    const s = await load(mapping.scope)
    if (!s?.grant || s.grant.eventId !== eventId || s.grant.grantId !== grantId) return 'cancelled'
    return stop({chatId: s.chatId, senderHash: s.senderHash, createdAt: Math.max(through, s.joinedAt || 0)}, mapping.scope,
      digest(key, 'revocation', `${eventId}:${grantId}`), true, {eventId, grantId})
  }
  return {processMessage, notifyApproved, revoke, resumeDeletion, cleanupImage}
}
