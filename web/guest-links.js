import {organiserCode} from './photo-index.js'
import {createHostKeys} from './private-search.js'

const el=id=>document.getElementById(id)

// Safari requires clipboard access during the click. Resolve the URL after
// the server has checked the organiser and created the event's guest link.
async function copy(value){
  if(typeof value==='string')return navigator.clipboard.writeText(value)
  if(window.ClipboardItem&&navigator.clipboard?.write){
    const text=value.then(url=>new Blob([url],{type:'text/plain'}))
    return navigator.clipboard.write([new ClipboardItem({'text/plain':text})])
  }
  return navigator.clipboard.writeText(await value)
}

export function setupSharing({auth,api,link,displayLink}){
  let phone,privateTest=false,shared=false,preparing=false,timer
  const note=message=>{
    clearTimeout(timer)
    el('copyStatus').textContent=message
    timer=setTimeout(()=>el('copyStatus').textContent='',3000)
  }
  const manual=(value,label)=>{
    const field=el(label==='Phone number'?'phoneFallback':'privateCode')
    field.value=value
    field.setAttribute('aria-label',label)
    field.hidden=false
    field.focus()
    field.select()
    field.onblur=()=>{field.hidden=true;field.value=''}
  }
  el('copyCode').onclick=async()=>{
    const code=organiserCode(auth)
    try{await copy(code);note('Organiser code copied. Keep it private.')}
    catch{manual(code,'Private organiser code')}
  }
  el('copyPhone').onclick=async()=>{
    if(!phone)return
    try{await copy(phone);note('Phone number copied. Guests need the link to join this event.')}
    catch{manual(phone,'Phone number')}
  }
  const invite=async()=>{
    const keys=await createHostKeys(auth)
    const data=await api('invite',{keys,album:!privateTest,confirmSharing:!privateTest&&!shared})
    if(!privateTest)shared=true
    return data
  }
  async function share(qr){
    if(preparing)return
    if(!privateTest&&!shared&&!confirm('Anyone with this new link can see every photo, including future uploads. Has everyone pictured agreed to sharing the full album?'))return
    preparing=true
    el('guestLink').disabled=el('guestQR').disabled=true
    const result=invite()
    try{
      if(!qr){
        const url=result.then(link)
        // A browser can reject clipboard access before the network resolves.
        url.catch(()=>{})
        try{
          await copy(url)
          note(privateTest?'Guest link copied.':'Guest link copied. Anyone with this link can browse the album.')
          return
        }catch{/* Use the selectable link and QR code instead. */}
      }
      displayLink(await result,privateTest?'Private phone test':'Guest album link')
    }catch(err){note(err.message||'Could not create the guest link. Try again.')}
    finally{preparing=false;el('guestLink').disabled=el('guestQR').disabled=false}
  }
  el('guestLink').onclick=()=>share(false)
  el('guestQR').onclick=()=>share(true)
  return event=>{
    phone=event.line
    privateTest=!!event.testOnly
    shared=!!event.sharedAlbum
    el('copyPhone').hidden=!phone
    el('lineNote').textContent=phone?phone+(event.sandbox?' · Test phone only':' · Start with the guest link'):
      'Guests can use a selfie in their browser.'
  }
}
