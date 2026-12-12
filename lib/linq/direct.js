import {seal} from '../../web/private-search.js'
import {validMediaId} from './attachments.js'

export const joinFirst = 'Send the JOIN message from your organiser first. Wait for our reply before sending a photo.'
export const steps = `1. Text I AGREE followed by your first and last name in one message. Example: I AGREE Alex Smith
2. Wait for our reply asking for your selfie.
3. Only then send one JPEG or PNG selfie by iMessage or MMS, without a caption.`
export const instructions = `If you’re 18 or older and agree to face matching, follow these steps within 10 minutes.
${steps}

Linq receives your selfie. FindMe measures your face on our server and asks Linq to delete the photo. Linq may keep it until deletion. The organiser's browser uses encrypted measurements to find matches for up to an hour. You can save photos we send here.`
export const ready = 'Thanks! Send one JPEG or PNG selfie now by iMessage or MMS. Show just your face. Leave the caption blank. Reply DELETE to withdraw.'
export const expired = 'Your 10-minute selfie window ended. Send the JOIN message again and wait for our reply.'
export const submitted = 'We received your request. We’ll send approved photos here. Reply DELETE to withdraw.'

// A consent is valid for one image in the current grant. Persist the operation
// before downloading so another message cannot consume the same consent.
export async function receiveImage({message,id,grant,session,now,client,mutate,verify,capture,recognise}){
  const image=message.parts[0]
  const retry = 'To try again, follow these steps.\n' + steps
  const skipped = 'This attachment was not downloaded. '
  if (!grant || !session.cameraUntil) return skipped + joinFirst
  const consent = session.consent
  if (consent?.outcome === 'submitted') return submitted
  if (session.cameraUntil <= now()) return skipped + expired
  if (!consent || !capture || consent.grant !== grant.grantId || consent.until <= now() ||
      (consent.operation && consent.operation !== id)) return skipped + retry
  if (!consent.confirmedAt) return skipped + 'We haven’t confirmed your name yet. ' + retry
  if (message.createdAt <= consent.confirmedAt)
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
  if (outcome === 'invalid') return 'We need a clear close-up of just your face. ' + retry
  if (outcome === 'download') return 'We couldn’t download your selfie from Linq. ' + retry
  return 'FindMe couldn’t process your selfie. ' + retry
}
