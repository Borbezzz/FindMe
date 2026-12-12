import {seal} from '../../web/private-search.js'
import {validMediaId} from './attachments.js'

export const joinFirst = `Send the JOIN message from your organiser first.

Wait for our reply before sending a photo.`

export const steps = `1. Text I AGREE with your first and last name in one message.
Example: I AGREE Alex Smith

2. Wait for our reply asking for your selfie.

3. Send one selfie without a caption.`

export function instructions(origin, testOnly = false) {
  const intro = testOnly ? 'This one-photo test sends a match automatically.' : 'FindMe sends matching photos here automatically after your organiser approves them.'
  return `${intro}

If you're 18+ and agree to face matching, follow these steps within 10 minutes.

${steps}

Linq receives your selfie. FindMe measures your face on our server.
Terms: ${origin}/terms.html#messages

STOP to end messages. DELETE to withdraw.`
}

export const ready = `Thanks! Send one clear selfie now.

Show just your face. Leave the caption blank.

Use iMessage or MMS. Send a JPEG or PNG up to 10 MB.`

export const expired = `Your 10-minute selfie window ended.

Send the JOIN message again and wait for our reply.`

export const submitted = `Selfie received! We're checking the album.

Allow about 1 minute for matching if the organiser has the album open. Review may take longer.

We'll send your photos here automatically once they're ready.

DELETE to withdraw.`

// A repeat message should not restart the estimate or suggest a new search.
export function searchStatus(session) {
  return session.lastRelease
    ? 'Your search is complete.\n\nTo start over, reply DELETE. Then send the JOIN message again.'
    : 'We already have your selfie.\n\nWe’ll reply here when the search finishes. No need to resend it.'
}

// A consent is valid for one image in the current grant. Persist the operation
// before downloading so another message cannot consume the same consent.
export async function receiveImage({message,id,grant,session,now,client,mutate,verify,capture,recognise}){
  const image=message.parts[0]
  const skipped = 'This attachment was not downloaded.\n\n'
  if (!grant || !session.cameraUntil) return skipped + joinFirst
  const consent = session.consent
  if (consent?.outcome === 'submitted') return consent.operation === id ? submitted : searchStatus(session)
  if (session.cameraUntil <= now()) return skipped + expired
  if (!consent || !capture || consent.grant !== grant.grantId || consent.until <= now() ||
      (consent.operation && consent.operation !== id)) return skipped + steps
  if (!consent.confirmedAt || message.createdAt <= consent.confirmedAt)
    return skipped + 'Wait for our reply asking for your selfie. Then send the photo again.'
  if (message.parts.length !== 1 || !validMediaId(image.id))
    return skipped + 'Send just one JPEG or PNG under 10 MB, without a caption.'
  const state=await mutate(s=>{
    if(s.consent?.op!==consent.op||s.consent.operation&&s.consent.operation!==id)throw Error('guest_unavailable')
    return {...s,consent:{...s.consent,operation:id},cleanupImage:image.id}
  })
  const check=async()=>{
    const live=await verify()
    if(live.consent?.operation!==id||live.consent.until<=now())throw Error('guest_unavailable')
  }
  const args={...grant,operationId:id}
  let outcome=state.consent.outcome
  let bytes,face,stage = 'service'
  try{
    await check()
    if(!outcome){
      const target=await capture(args)
      if(target.submitted)outcome='submitted'
      else{
        await client.checkChat(message.chatId,message.senderHash)
        stage = 'download'
        bytes=await client.attachments.read(image.id,check)
        stage = 'service'
        await check()
        face=await recognise(bytes)
        if(face){
          const packet=await seal(grant.eventId,target.pub,[face])
          await check()
          await capture({...args,label:consent.label,packet})
          outcome='submitted'
        }else outcome='invalid'
      }
    }
  }catch(e){
    if(e.message==='guest_unavailable')throw e
    outcome=stage
  }finally{
    bytes?.fill(0)
    face?.fill(0)
    try{
      if(outcome)await mutate(s=>({...s,consent:{...s.consent,label:undefined,outcome}}))
    }finally{
      await client.attachments.remove(image.id)
      await mutate(s=>({...s,cleanupImage:undefined}))
    }
  }
  if (outcome === 'submitted') return submitted
  if (outcome === 'invalid') return 'We need a clear close-up of just your face.\n\n' + steps
  if (outcome === 'download') return 'We couldn’t download your selfie from Linq.\n\n' + steps
  return 'FindMe couldn’t process your selfie.\n\n' + steps
}
