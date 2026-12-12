import {scorePhotos} from './similarity.js'
import {convert} from './photo.js'
import QRCode from 'qrcode'
import {zipSync} from 'fflate'
import {referenceFace,ready} from './match.js'
import {album,photoLoader} from './album.js'
import {albumLimit,readCode} from './photo-index.js'
import {setupSharing,copied} from './guest-links.js'
import {composeMessage} from './message-link.js'
import {seal} from './private-search.js'
const el=id=>document.getElementById(id)
const tell=s=>el(el('finder').open?'finderStatus':'status').textContent=s
const reveal=(...ids)=>ids.forEach(id=>el(id).hidden=false)
const auth=Object.fromEntries(new URLSearchParams(location.hash.slice(1)))
const selected=new Set(),images=new Map()
const link=({event,secret})=>location.origin+'/event.html#'+new URLSearchParams({event,secret})
const library=album(auth,api),previews=photoLoader(api)
let busy=false,request=null,hostPublicKey,hostTimer,version,edit=0
let coverUrl
const showSharing=setupSharing({auth,api,link,displayLink})
// The event cover tracks the title even when it wraps or the web font loads late.
new ResizeObserver(([entry])=>{
  if(document.body.classList.contains('organising'))
    el('eventCover').style.setProperty('--titleHeight',entry.contentRect.height+'px')
}).observe(el('title'))
function displayCover(file){
  if(coverUrl)URL.revokeObjectURL(coverUrl)
  el('eventCover').hidden=!file
  el('miniCover').hidden=!file
  coverUrl=file?URL.createObjectURL(file):null
  if(file)el('miniCover').src=el('eventCover').src=coverUrl
}
el('coverFile').onchange=()=>{
  const file=el('coverFile').files[0]
  displayCover(file)
  el('coverLabel').textContent=file?'Change cover photo':'Add a cover photo'
}
function hideLink(){
  el('links').close()
}
el('closeQR').onclick=hideLink
function chooseTab(create){
  displayCover(create?el('coverFile').files[0]:null)
  el('create').hidden=!create
  el('reopen').hidden=create
  el('newEvent').setAttribute('aria-pressed',String(create))
  el('returnEvent').setAttribute('aria-pressed',String(!create))
  tell('')
}
el('newEvent').onclick=()=>chooseTab(true)
el('returnEvent').onclick=()=>chooseTab(false)
action('reopen',async()=>{
  const input=el('code').value.trim()
  let credentials
  if(input.startsWith('https://')||input.startsWith('http://')){
    const url=new URL(input)
    const data=new URLSearchParams(url.hash.slice(1))
    if(url.origin!==location.origin||url.pathname!=='/event.html')throw new Error('Paste the organiser link for this site.')
    credentials={event:data.get('event'),secret:data.get('secret')}
  }else credentials=readCode(input)
  const result=await api('reopen',credentials)
  if(result.role!=='host')throw new Error('Use the private organiser link or code.')
  enter(credentials)
},'onsubmit')

// A pasted event link can change just the fragment of an already open page.
window.addEventListener('hashchange',()=>location.reload())
window.addEventListener('pagehide',()=>{clearInterval(hostTimer);library.clear();previews.clear()})
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})
function resetSelection(){
  request=null
  selected.clear()
  el('matchNote').textContent=''
  resetRanking()
  el('guestPreview').hidden=true
  hideLink()
  for(const b of el('requests').querySelectorAll('button'))b.setAttribute('aria-pressed','false')
  update()
}
function saveFile(href,name){
  const a=document.createElement('a')
  a.href=href
  a.download=name
  a.click()
}

function action(id,fn,ev='onclick'){
  el(id)[ev]=async e=>{
    if(ev==='onsubmit')e.preventDefault()
    if(busy)return tell('Wait for the current action to finish.')
    busy=true
    hideLink()
    edit++
    tell('')
    try{await fn(e)}catch(err){tell(err.message||'Try again.')}finally{busy=false}
  }
}
async function api(action,body={}){
  const res=await fetch('/api/event',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({event:auth.event,secret:auth.secret,action,...body})})
  if(!res.ok)throw Object.assign(new Error((await res.json().catch(()=>({}))).error||'Could not reach event storage.'),{status:res.status})
  return action==='photo'||action==='cover'?res.blob():res.json()
}
function displayLink(data,message){
  el('url').value=link(data)
  el('kind').textContent=message
  QRCode.toCanvas(el('qr'),el('url').value,{width:240,margin:4})
  el('saveQR').onclick=()=>saveFile(el('qr').toDataURL(),'FindMe-invite.png')
  el('copy').textContent='Copy link'
  el('links').showModal()
}
el('copy').onclick=async()=>{
  try{await navigator.clipboard.writeText(el('url').value);el('copy').textContent='Copied'}
  catch{el('url').select();tell('Copy the selected address.')}
}
function renewing(){
  const photos=request?.renewalPhotos
  return !!photos&&photos.length===selected.size&&photos.every(id=>selected.has(id))
}
function update(){
  el('review').classList.toggle('empty',!selected.size&&!request)
  el('share').disabled=!selected.size
  el('remove').disabled=!selected.size
  const label=renewing()?'Renew gallery for '+request.label:request?'Approve for '+request.label:'Share selection'
  el('share').textContent=label+' ('+selected.size+')'
  for(const [id,{tile}] of images)tile.setAttribute('aria-pressed',String(selected.has(id)))
}
el('findPhotos').onclick=()=>el('finder').showModal()
el('closeFinder').onclick=()=>el('finder').close()
el('finder').onclick=e=>{
  if(e.target!==el('finder'))return
  const {left,right,top,bottom}=e.target.getBoundingClientRect()
  if(e.clientX<left||e.clientX>right||e.clientY<top||e.clientY>bottom)e.target.close()
}

async function view(snapshot){
  const event=snapshot?.role?snapshot:await api('view')
  const host=event.role==='host',browsing=event.role==='invite'&&event.sharedAlbum===true
  document.body.classList.toggle('organising',host)
  document.body.classList.toggle('browsing',browsing)
  el('eyebrow').textContent=host?'Organiser':browsing?'Event album':'Private event'
  el('title').textContent=event.name
  if(event.cover&&!coverUrl)displayCover(await api('cover'))
  if(host&&!event.cover){
    el('eventCover').src='/mark.svg'
    el('eventCover').alt=''
    el('eventCover').classList.add('defaultCover')
    reveal('eventCover')
  }
  el('description').textContent={
    invite:event.line?'Request your photos by message or use this browser.':'Add a selfie to request your photos. Your organiser checks each match.',
    guest:event.photos.length?'Your host has shared these photos.':event.until?'Your selection is no longer available.':'Waiting for host review. This page checks for photos every 15 seconds for 10 minutes.',
    host:'Anyone with the public link can view all photos. Keep this page open to match requests.',gallery:'Your private selection. Tap a photo to save it.'}[event.role]
  if(event.role==='invite'){
    if(!browsing&&(!event.pub||!crypto.subtle)){
      el('description').textContent=event.pub
        ?'Open this invite in a browser that supports secure connections to use your selfie.'
        :'Ask the organiser to copy a new guest link. Then refresh this page to add your selfie.'
      return
    }
    if(browsing){
      el('description').textContent=''
      el('joinAnother').hidden=true
      el('eyebrow').after(el('count'))
      if(event.line)reveal('selfiePrivacy')
    }
    if(event.line){
      const {join,href}=composeMessage({line:event.line,joinSecret:event.joinSecret,event:auth.event,secret:auth.secret},navigator)
      const textInvite=auth.sms===event.line&&!browsing
      el('smsNumber').textContent=event.line
      el('sms').href=href
      reveal('byText','sms')
      if(textInvite){
        el('description').textContent=''
        el('sms').textContent='Open Messages'
      }
      el('sandboxNote').hidden=!event.testPhoneOnly
      el('copyJoin').onclick=async()=>{
        try{
          await navigator.clipboard.writeText(join)
          el('joinFallback').hidden=true
          el('smsHint').textContent=''
          copied(el('copyJoin'))
        }catch{
          const field=el('joinFallback')
          field.value=join
          field.hidden=false
          field.select()
          el('smsHint').textContent='Copy the selected text and paste it into Messages.'
        }
      }
      if(textInvite&&/iPhone|iPad|iPod|Android/.test(navigator.userAgent)){
        // A recipient can always tap Open Messages if the browser blocks app launches.
        if(document.visibilityState==='visible')el('sms').click()
      }
    }
    if(event.pub&&crypto.subtle){
      hostPublicKey=event.pub
      if(browsing){
        el('label').required=false
        el('label').parentElement.hidden=true
        el('searchNote').textContent='The organiser’s browser uses your face measurements to find matches for up to one hour.'
        el('submitSearch').firstChild.textContent='Find my photos '
      }
      reveal('request','capture')
      if(browsing||event.line){
        el('finderStatus').before(el('capture'))
        if(!event.line)el('findPhotos').textContent='Find my photos'
        reveal('findPhotos')
      }
    }
    if(event.line||hostPublicKey)reveal('requestOptions')
    if(!browsing)return
  }
  if(event.role==='guest'){
    reveal('guest')
    if(event.albumSearch){
      const expired=event.searchUntil<=Date.now()
      el('description').textContent=event.photos.length?'Here are your likely matches. Tap a photo to save it.':
        event.noMatch?'No matches found. Go back to the album and try a clearer selfie.':
        event.until||expired?'This search has ended. Start a new search from the album.':'Looking for your photos…'
      el('guestNote').textContent=event.photos.length?'Anyone with this private link can see these photos.':
        'Your results will appear here when the organiser’s browser finishes matching.'
      el('guestNote').hidden=!!(event.noMatch||expired||event.until&&!event.photos.length)
      el('check').hidden=!!(event.until||expired)
      el('withdraw').textContent=event.until?'Delete search results':'Cancel search'
    }else if(event.searchUntil)el('description').textContent+=event.searchUntil>Date.now()?
      ' Matching access ends at '+new Date(event.searchUntil).toLocaleTimeString()+'.':
      ' Matching expired. The host can still select photos manually.'
    if(!event.photos.length&&!event.until&&(!event.albumSearch||event.searchUntil>Date.now()))watchRequest(event.albumSearch)
  }
  if(host){
    showSharing(event)
    el('requests').replaceChildren()
    reveal('host','workspace','danger','review')
    if(event.testOnly){
      el('description').textContent='Private phone test. Keep this page open for automatic delivery to the registered phone.'
      el('uploadTools').hidden=true
    }
    el('review').hidden=!event.photos.length
    el('panel').classList.add('hostPanel')
    el('uploadTools').open=!event.photos.length
    reveal('add')
  }
  if(event.role==='upload'){el('description').textContent='This upload link is no longer available.';return}
  tell(event.photos.length?'Loading photos…':'')
  reveal('panel')
  el('expiry').textContent='Access ends '+new Date(event.until||event.expires).toLocaleString()+'.'
  el('heading').textContent=host?'Event photos':browsing?'All photos':'Your photos'
  el('count').textContent=event.photos.length+(event.photos.length===1?' photo':' photos')
  // An organiser refresh can change requests without changing any photos.
  const grid=el('grid'),priorScroll=grid.scrollTop
  const current=new Set(event.photos)
  for(const [id,{tile}] of images)if(!current.has(id)){
    previews.remove(tile)
    tile.remove()
    images.delete(id)
  }
  resetSelection()
  el('download').hidden=true
  if(!images.size)grid.textContent=event.photos.length?'':host?'Add photos to start matching requests.':'No photos yet.'
  for(const [index,id] of event.photos.entries()){
    const existing=images.get(id)
    if(existing){
      existing.tile.querySelector('img').alt='Photo '+(index+1)
      existing.tile.querySelector('.shotGroup')?.remove()
      continue
    }
    const tile=document.createElement(host||browsing?'button':'a')
    const img=new Image()
    img.alt='Photo '+(index+1)
    tile.append(img)
    if(host)tile.onclick=()=>{
      if(busy)return
      selected.has(id)?selected.delete(id):selected.add(id)
      update()
      hideLink()
    }
    else if(browsing)tile.onclick=()=>preview(index)
    else tile.download='FindMe-'+(index+1)+'.jpg'
    images.set(id,{tile})
    grid.append(tile)
    previews.watch(id,tile,img,{host,browsing})
  }
  grid.scrollTop=priorScroll
  tell('')
  if(host){
    el('compare').hidden=images.size<2||images.size>30||!event.groupChecks
    el('group').disabled=false
    el('groupNote').textContent='Luxor compares scores only. Your photos and face data stay out of this check.'
    update()
    await refreshRequests(event)
    watchHost(event.sharedAlbum)
  }
  el('download').hidden=host||browsing||!event.photos.length
  if(event.role==='guest')el('panel').hidden=!event.photos.length
}
let position=-1
async function preview(index){
  if(index<0||index>=images.size)return
  const {tile}=Array.from(images.values())[index]
  position=index
  try{await tile.load()}catch{tell('Could not load that photo. Try again.');return}
  if(position!==index||!tile.url)return
  el('fullPhoto').src=el('savePhoto').href=tile.url
  el('fullPhoto').alt='Photo '+(index+1)
  el('photoPosition').textContent=(index+1)+' of '+images.size
  el('savePhoto').download='FindMe-'+(index+1)+'.jpg'
  el('backPhoto').disabled=index===0
  el('nextPhoto').disabled=index===images.size-1
  if(!el('lightbox').open)el('lightbox').showModal()
}
el('closePhoto').onclick=()=>el('lightbox').close()
el('lightbox').onclose=()=>{
  position=-1
  el('fullPhoto').removeAttribute('src')
  el('savePhoto').removeAttribute('href')
}
el('backPhoto').onclick=()=>preview(position-1)
el('nextPhoto').onclick=()=>preview(position+1)
el('lightbox').onkeydown=e=>{
  if(e.key==='ArrowLeft')el('backPhoto').click()
  if(e.key==='ArrowRight')el('nextPhoto').click()
}
action('create',async e=>{
  const file=el('coverFile').files[0]
  const cover=file?await convert(file):undefined
  const result=await api('create',{name:e.target.elements.name.value,cover,sharedAlbum:true})
  enter(result)
},'onsubmit')
el('files').onchange=()=>el('filename').textContent=el('files').files.length+' selected'
function showIndexProgress(done,total,loading=false){
  const bar=el('indexBar')
  bar.max=total
  bar.value=done
  el('indexStage').textContent=loading?'Loading saved index':'Scanning photos'
  el('indexCount').textContent=done+' of '+total+' · '+Math.floor(100*done/total)+'%'
  el('progress').textContent=''
  reveal('indexProgress')
}
action('add',async e=>{
  const files=Array.from(el('files').files)
  if(files.length+images.size>albumLimit)throw new Error('An event can hold up to '+albumLimit+' photos.')
  let n=0
  try{
    showIndexProgress(0,files.length)
    for(const file of files){
      await library.add(await convert(file))
      n++
      showIndexProgress(n,files.length)
    }
  }catch(err){
    await view()
    tell(n+' uploaded. '+err.message)
    return
  }finally{
    el('indexProgress').hidden=true
  }
  e.target.reset()
  el('filename').textContent='Select photos'
  await view()
  tell(n+' uploaded and indexed.')
},'onsubmit')
action('refresh',view)
action('group',async()=>{
  const note=el('groupNote')
  const tiles=Array.from(images.values(),entry=>entry.tile)
  note.textContent='Checking similar shots…'
  try{
    for(const tile of tiles)await tile.load()
    const scores=await scorePhotos(tiles)
    const {groups,remaining}=await api('group',{photos:[...images.keys()],scores})
    for(const tile of tiles)tile.querySelector('.shotGroup')?.remove()
    groups.forEach((group,i)=>group.forEach((index,j)=>{
      const label=document.createElement('span')
      label.className='shotGroup'
      label.textContent='Set '+(i+1)+(j===0?' · Top contrast':'')
      tiles[index].append(label)
    }))
    note.textContent=groups.length?'Photos with the same set number look alike. Your selection is unchanged.':'No similar shots found.'
    el('group').disabled=true
    if(!remaining)note.textContent+=' All three checks used.'
  }catch(error){
    note.textContent=error.message
  }
})
action('share',async()=>{
  if(request){
    const renew=renewing()
    const effect=renew?'Renew the expired gallery for up to one hour? You’ll get a new link to share privately. No alert will be sent.':'This replaces any previous selection.'
    if(!confirm('Have you verified '+request.label+' in person and checked every selected photo? '+(request.direct?'Linq sends up to three photos at a time. Guests can request the rest in chat. Delivered copies can be saved. ':'')+effect))return
    const result=await api('approve',{id:request.id,photos:[...selected],verified:true,renew})
    await view()
    if(result.renewal){
      displayLink(result.renewal,'Share only with the verified guest. This link expires at '+new Date(result.renewal.expires).toLocaleTimeString()+'.')
      tell('Gallery renewed. No alert was sent.')
      return
    }
    tell('Approved. The guest can now open their photos from their request page.')
    return
  }
  const result=await api('share',{photos:[...selected]})
  displayLink(result,'Anyone with this link can see the selected photos until '+new Date(result.expires).toLocaleTimeString()+'.')
})
action('query',async e=>{
  const file=e.target.files[0]
  e.target.value=''
  if(!file||!confirm('Did the guest agree to use this selfie for matching?'))return
  const url=URL.createObjectURL(file)
  try{
    await ready()
    showMatches(library.match([await referenceFace(url)]))
  }finally{URL.revokeObjectURL(url)}
},'onchange')
function resetRanking(){
  const grid=el('grid')
  let next=grid.firstElementChild
  for(const {tile} of images.values()){
    tile.querySelector('.suggestion')?.remove()
    if(tile!==next)grid.insertBefore(tile,next)
    next=tile.nextElementSibling
  }
}
function showMatches(hits){
  resetRanking()
  for(const id of hits.slice().reverse()){
    const {tile}=images.get(id)
    const label=document.createElement('span')
    label.className='suggestion'
    label.textContent='Possible match'
    tile.append(label)
    el('grid').prepend(tile)
  }
  el('grid').scrollTop=0
  const note=hits.length?hits.length+' suggested. Select the correct photos.':'No close matches. Check the album manually.'
  if(request)el('matchNote').textContent=note
  else tell(note)
}
function fingerprint(data){return JSON.stringify([data.photos,data.indexed,data.requests])}
async function refreshRequests(data){
  const progress=el('progress')
  try{
    await library.load(data,showIndexProgress)
    await library.scan(data.requests)
    for(const item of data.requests)if(item.albumSearch&&item.search){
      const hits=library.hits(item.id)
      // A failed read or decryption must never look like a completed search with zero hits.
      if(!hits)throw new Error('Retry album search.')
      await api('albumResult',{id:item.id,scanned:data.photos,photos:hits})
    }
    if(data.testOnly){
      for(const item of data.requests)if(item.auto&&item.search){
        const ids=library.hits(item.id)
        if(ids?.length===1){
          await api('approve',{id:item.id,photos:ids,automatic:true})
          return view()
        }
      }
    }
    progress.textContent=data.photos.length?data.photos.length+' indexed · Checking for requests':''
    version=fingerprint(data)
  }catch{
    version=null
    progress.textContent='Index incomplete. Refresh to retry.'
  }finally{
    el('indexProgress').hidden=true
  }
  if(request){
    const current=data.requests.find(r=>r.id===request.id)
    if(!current||current.search!==request.search||current.shared!==request.shared)resetSelection()
  }
  renderRequests(data.requests.filter(item=>!item.albumSearch))
}
function watchHost(sharedAlbum){
  clearInterval(hostTimer)
  let checking=false
  hostTimer=setInterval(async()=>{
    if(busy||checking)return
    checking=true
    const before=edit
    let data
    try{data=await api('view')}catch(err){
      if(err.status===404){clearInterval(hostTimer);library.clear();location.reload()}
      return
    }finally{checking=false}
    if(busy||before!==edit||fingerprint(data)===version)return
    busy=true
    try{
      if(data.photos.join()!==Array.from(images.keys()).join())await view(data)
      else await refreshRequests(data)
    }catch{tell('Refresh to check the latest photos.')}finally{busy=false}
  },sharedAlbum?3000:10000)
}
action('revoke',async()=>{
  if(!confirm('Cancel all requests, remove their face measurements and disable guest and gallery links?'))return
  await api('revoke')
  await view()
  tell('Previous links revoked.')
})
action('delete',async()=>{
  if(!confirm('Permanently delete this event and all uploaded photos?'))return
  await api('delete')
  location.replace('/')
})
function enter(data){
  history.replaceState(null,'',link(data))
  location.reload()
}
function renderRequests(items){
  const list=el('requests')
  list.replaceChildren()
  for(const entry of items){
    const b=document.createElement('button'),detail=document.createElement('small')
    b.textContent=entry.label
    b.setAttribute('aria-pressed',String(request?.id===entry.id))
    const hits=library.hits(entry.id)
    detail.textContent=entry.shared?'Shared':entry.renewalPhotos?'Gallery expired':entry.search?(hits?hits.length+' suggested':'Review'):entry.expired?'Search expired':'Manual'
    b.append(detail)
    list.append(b)
    b.onclick=async()=>{
      if(busy)return tell('Finish loading photos first.')
      busy=true
      resetSelection()
      tell('')
      try{
        request=entry
        b.setAttribute('aria-pressed','true')
        el('suggest').hidden=!entry.search
        el('matchNote').textContent=entry.expired?'Matching expired. Choose photos manually.':''
        if(entry.renewalPhotos){
          for(const id of entry.renewalPhotos)selected.add(id)
          el('matchNote').textContent='Gallery expired. Review the previous selection before renewing, or choose different photos.'
        }
        tell('')
        el('person').textContent='Review for '+entry.label
        reveal('guestPreview')
        if(entry.search&&hits)showMatches(hits)
        update()
        el('panel').scrollIntoView({behavior:'smooth',block:'nearest'})
      }catch(e){tell(e.message)}
      finally{busy=false}
    }
  }
}

action('suggest',async()=>{
  try{
    const data=await api('view')
    if(data.photos.join()!==Array.from(images.keys()).join())return view(data)
    await refreshRequests(data)
    const hits=request&&library.hits(request.id)
    if(!hits)throw new Error('Search has expired or is unavailable.')
    showMatches(hits)
  }catch(err){
    el('matchNote').textContent='Search unavailable. Refresh or choose photos manually.'
    throw err
  }
})
action('dismiss',async()=>{
  if(!confirm('Remove this request, its face measurements and access to the selection?'))return
  await api('dismiss',{id:request.id})
  await view()
})
action('remove',async()=>{
  if(!confirm('Permanently remove the selected photos from the event and every shared gallery?'))return
  await api('remove',{photos:[...selected]})
  await view()
})
action('clear',resetSelection)
function selfieThumb(id,file){
  const img=el(id)
  if(img.src)URL.revokeObjectURL(img.src)
  img.removeAttribute('src')
  img.hidden=true
  if(!file||file.size>15*1024*1024||!['image/png','image/jpeg','image/webp'].includes(file.type))return
  img.onload=()=>{img.hidden=false}
  img.src=URL.createObjectURL(file)
}
function clearSelfieThumbs(){
  selfieThumb('faceThumb')
  selfieThumb('secondThumb')
}
el('request').addEventListener('reset',clearSelfieThumbs)
window.addEventListener('pagehide',clearSelfieThumbs)
el('face2').onchange=()=>{
  const chosen=!!el('face2').files.length
  selfieThumb('secondThumb',el('face2').files[0])
  el('secondName').textContent=chosen?'Change second selfie':'Add another angle (optional)'
  el('removeSecond').hidden=!chosen
  el('permission').checked=false
}
el('removeSecond').onclick=()=>{el('face2').value='';el('face2').onchange()}
el('face').onchange=()=>{
  const chosen=!!el('face').files.length
  selfieThumb('faceThumb',el('face').files[0])
  el('agree').hidden=el('clearFace').hidden=el('second').hidden=!chosen
  el('permission').required=chosen
  el('removeSecond').onclick()
  el('faceName').textContent=chosen?'Change your selfie':'Add your selfie'
}
el('clearFace').onclick=()=>{el('face').value='';el('face').onchange()}
action('request',async()=>{
  const files=[el('face').files[0],el('face2').files[0]].filter(Boolean)
  const consent=el('permission').checked
  if(!files.length)throw new Error('Choose a clear selfie first.')
  if(!hostPublicKey||!consent)throw new Error('Review the private search consent first.')
  const queries=[]
  const controls=el('request').querySelectorAll('button,input')
  controls.forEach(c=>c.disabled=true)
  try{
    tell('Checking your selfie on this device…')
    await ready()
    for(const file of files){
      if(file.size>15*1024*1024||!['image/png','image/jpeg','image/webp'].includes(file.type))
        throw new Error('Choose JPG, PNG or WebP under 15 MB.')
      const url=URL.createObjectURL(file)
      try{queries.push(await referenceFace(url))}finally{URL.revokeObjectURL(url)}
    }
    const search=await seal(auth.event,hostPublicKey,queries)
    const result=await api('request',{label:el('label').value,search,consent})
    el('request').reset()
    if(document.body.classList.contains('browsing'))return location.assign(link(result))
    enter(result)
  }finally{
    queries.forEach(q=>q.fill(0))
    controls.forEach(c=>c.disabled=false)
  }
},'onsubmit')
function watchRequest(albumSearch){
  const start=Date.now()
  const until=Date.now()+10*60*1000
  const timer=setInterval(async()=>{
    if(document.hidden||busy)return
    if(Date.now()>until){
      clearInterval(timer)
      tell('Use Check for photos to refresh your request.')
      return
    }
    busy=true
    try{
      const data=await api('view')
      if(data.photos.length||data.until||(albumSearch&&data.searchUntil<=Date.now())){
        clearInterval(timer)
        location.reload()
      }else if(albumSearch&&Date.now()-start>15000){
        tell('Still waiting. The organiser needs to keep the event page open for matching.')
      }
    }catch(err){
      clearInterval(timer)
      tell(err.message)
    }finally{busy=false}
  },albumSearch?2000:15000)
}
action('check',()=>location.reload())
action('withdraw',async()=>{
  if(!confirm('Delete your request and revoke your photo access?'))return
  await api('withdraw')
  location.replace('/')
})
action('download',async()=>{
  tell('Preparing your photos…')
  const entries={}
  let i=0
  for(const {tile} of images.values()){
    const file=await tile.load()
    entries['FindMe-'+(++i)+'.jpg']=new Uint8Array(await file.arrayBuffer())
  }
  const zip=URL.createObjectURL(new Blob([zipSync(entries,{level:0})],{type:'application/zip'}))
  saveFile(zip,'FindMe.zip')
  setTimeout(()=>URL.revokeObjectURL(zip),30000)
  tell('Download started.')
})
if(auth.event&&auth.secret){
  busy=true
  view().catch(e=>tell(e.message)).finally(()=>{busy=false})
}
else {reveal('start');chooseTab(location.hash!=='#reopen')}
