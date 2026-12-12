import {seal} from '../../web/private-search.js'
import {validMediaId} from './attachments.js'

export const instructions="To get photos in this chat, reply I AGREE followed by your name, then send one selfie by iMessage or MMS. You confirm you're an adult and agree to face matching. Linq receives your photo. FindMe measures it on the server, asks Linq to delete it and sends encrypted measurements to the organiser for up to an hour. Linq may retain media until deletion. Delivered photos can be saved."

// A consent is valid for one image in the current grant. Persist the operation
// before downloading so another message cannot consume the same consent.
export async function receiveImage({message,id,grant,session,now,client,mutate,verify,capture,recognise}){
  const image=message.parts[0]
  const retry='Send I AGREE followed by your name, wait for confirmation, then send one JPEG or PNG selfie.'
  if(!grant||message.parts.length!==1||!validMediaId(image.id)||!session.consent||!capture)
    return 'This attachment was not downloaded. '+retry
  const consent=session.consent
  if(consent.grant!==grant.grantId||consent.at>=message.createdAt||consent.until<=now()||
    (consent.operation&&consent.operation!==id))return 'This attachment was not downloaded. '+retry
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
  let bytes,face
  try{
    await check()
    if(!outcome){
      const target=await capture(args)
      if(target.submitted)outcome='submitted'
      else{
        await client.checkChat(message.chatId,message.senderHash)
        bytes=await client.attachments.read(image.id,check)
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
    outcome='failed'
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
  if(outcome==='submitted')return 'Your photo request is in. We will send approved photos here. Reply DELETE to withdraw.'
  return (outcome==='invalid'?'Choose a brighter close-up showing just your face. ':'We could not read this photo. ')+retry
}
