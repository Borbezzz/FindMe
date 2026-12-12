import {createHostKeys} from './private-search.js'
import {messageLink} from './message-link.js'

const el=id=>document.getElementById(id)

// Keep the clipboard operation inside the click on browsers that require it.
async function copy(value){
  if(typeof value==='string')return navigator.clipboard.writeText(value)
  if(window.ClipboardItem&&navigator.clipboard?.write){
    const text=value.then(url=>new Blob([url],{type:'text/plain'}))
    text.catch(()=>{})
    return navigator.clipboard.write([new ClipboardItem({'text/plain':text})])
  }
  return navigator.clipboard.writeText(await value)
}

let lastButton,resetTimer
export function copied(button){
  clearTimeout(resetTimer)
  lastButton?.classList.remove('copied')
  button.classList.add('copied')
  lastButton=button
  resetTimer=setTimeout(()=>button.classList.remove('copied'),2300)
}

export function setupSharing({auth,api,link,displayLink}){
  let privateTest=false,shared=false,preparing=false
  function manual(url,privateLink){
    const field=el(privateLink?'privateCode':'phoneFallback')
    field.value=url
    field.hidden=false
    field.focus()
    field.select()
    field.onblur=()=>{field.hidden=true;field.value=''}
    el('copyStatus').textContent='Clipboard access is off. Copy the selected link manually.'
  }
  async function write(button,value,privateLink=false){
    el('copyStatus').textContent=''
    try{await copy(value)}
    catch{return manual(await value,privateLink)}
    copied(button)
  }
  el('copyCode').onclick=()=>write(el('copyCode'),link(auth),true)
  async function invite(text){
    const keys=await createHostKeys(auth)
    const album=!text&&!privateTest
    const data=await api('invite',{keys,album,confirmSharing:album&&!shared})
    if(album)shared=true
    if(text)return messageLink(link(data),data.line)
    return data
  }
  async function share(action){
    if(preparing)return
    const text=action==='copyPhone'
    if(!text&&!privateTest&&!shared&&!confirm('Anyone with this new link can see every photo, including future uploads. Has everyone pictured agreed to sharing the full album?'))return
    preparing=true
    const button=el(action)
    button.setAttribute('aria-busy','true')
    try{
      if(action==='guestQR'){
        displayLink(await invite(false),privateTest?'Private phone test':'Public album link')
        return
      }
      const url=text?invite(true):invite(false).then(link)
      url.catch(()=>{})
      await write(button,url)
    }catch(err){el('copyStatus').textContent=err.message||'Could not create the link. Try again.'}
    finally{preparing=false;button.removeAttribute('aria-busy')}
  }
  for(const id of ['guestLink','copyPhone','guestQR'])el(id).onclick=()=>share(id)
  return event=>{
    privateTest=!!event.testOnly
    shared=!!event.sharedAlbum
    el('albumLabel').textContent=privateTest?'Copy test invite':'Copy public link'
    el('copyPhone').disabled=!event.line
    el('lineNote').textContent=event.line?event.line+(event.testPhoneOnly?' · Test phone only':' · iMessage or MMS'):
      'Texting unavailable. Guests can use the browser.'
  }
}
