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
let busy=false,hostPublicKey,hostTimer,version,edit=0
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
  selected.clear()
  resetRanking()
  hideLink()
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
function update(){
  el('selectionTools').classList.toggle('empty',!selected.size)
  el('share').disabled=!selected.size
  el('remove').disabled=!selected.size
  el('share').textContent='Share selection ('+selected.size+')'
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
    invite:event.line?'Find your photos by message or in this browser.':'Add a selfie to find your photos.',
    guest:event.photos.length?'Tap a photo to save it.':'Use your original invitation to start a new automatic search.',
    host:'Anyone with the public link can view all photos. Keep this page open to send matches automatically.',gallery:'Your private selection. Tap a photo to save it.'}[event.role]
  if(event.role==='invite'){
    if(event.phoneOnly)el('description').textContent='Use the registered phone for this test.'
    else if(!browsing&&(!event.pub||!crypto.subtle)){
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
        event.noMatch?'No matches found. Go back and try a clearer selfie.':
        event.until||expired?'This search has ended. Use your invitation to try again.':'Looking for your photos…'
      el('guestNote').textContent=event.photos.length?'Anyone with this private link can see these photos.':
        'Your photos will appear here automatically when the search finishes.'
      el('guestNote').hidden=!!(event.noMatch||expired||event.until&&!event.photos.length)
      el('check').hidden=!!(event.until||expired)
      el('withdraw').textContent=event.until?'Delete search results':'Cancel search'
      if(!event.until&&!expired)watchRequest()
    }
  }
  if(host){
    showSharing(event)
    reveal('host','workspace','danger','selectionTools')
    if(event.testOnly){
      el('description').textContent='Private phone test. Keep this page open for automatic delivery to the registered phone.'
      el('uploadTools').hidden=true
    }
    el('selectionTools').hidden=!event.photos.length
    el('panel').classList.add('hostPanel')
    el('uploadTools').open=!event.photos.length
    reveal('add')
  }
  if(event.role==='upload'){el('description').textContent='This upload link is no longer available.';return}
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
    watchHost()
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
  el('indexStage').textContent=loading?'Preparing selfie search':'Scanning new photos'
  el('indexCount').textContent=done+' of '+total+' · '+Math.floor(100*done/total)+'%'
  reveal('indexProgress')
}
action('add',async e=>{
  const files=Array.from(el('files').files)
  if(files.length+images.size>albumLimit)throw new Error('An event can hold up to '+albumLimit+' photos.')
  let n=0
  try{
    showIndexProgress(0,files.length)
    for(const file of files){
      await library.add(await convert(file),n+1<files.length)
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
  const result=await api('share',{photos:[...selected]})
  displayLink(result,'Anyone with this link can see the selected photos until '+new Date(result.expires).toLocaleTimeString()+'.')
})
action('query',async e=>{
  const file=e.target.files[0]
  e.target.value=''
  if(!file||!confirm('Did the guest agree to use this selfie for matching?'))return
  const url=URL.createObjectURL(file)
  try{
    const data=await api('view')
    if(data.photos.join()!==Array.from(images.keys()).join())await view(data)
    await library.load(data,showIndexProgress)
    await ready()
    showMatches(library.match([await referenceFace(url)]))
  }finally{
    el('indexProgress').hidden=true
    URL.revokeObjectURL(url)
  }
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
  tell(hits.length?hits.length+' possible matches.':'No close matches.')
}
function fingerprint(data){return JSON.stringify([data.photos,data.indexed,data.requests,data.uploading])}
async function refreshRequests(data){
  const progress=el('progress')
  try{
    if(data.uploading){
      progress.textContent='Matching starts when the upload finishes.'
      version=fingerprint(data)
      return
    }
    const searching=data.requests.some(item=>item.search)
    progress.textContent=searching?'Matching selfies…':''
    await library.load(data,showIndexProgress,{readSaved:searching})
    const retry=data.photos.length>0&&!await library.finishSearches(data)
    progress.textContent=retry?'Retrying a search…':data.photos.length?data.photos.length+' indexed · Keep this page open for automatic matching':
      searching?'Matching starts when you add photos.':''
    version=retry?null:fingerprint(data)
  }catch{
    version=null
    progress.textContent='Index incomplete. Refresh to retry.'
  }finally{
    el('indexProgress').hidden=true
  }
}
function watchHost(){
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
  },3000)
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
    const result=await api('request',{search,consent})
    el('request').reset()
    location.assign(link(result))
  }finally{
    queries.forEach(q=>q.fill(0))
    controls.forEach(c=>c.disabled=false)
  }
},'onsubmit')
function watchRequest(){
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
      if(data.photos.length||data.until||data.searchUntil<=Date.now()){
        clearInterval(timer)
        location.reload()
      }else if(Date.now()-start>15000){
        tell('Still waiting for the album. This page will update automatically.')
      }
    }catch(err){
      clearInterval(timer)
      tell(err.message)
    }finally{busy=false}
  },2000)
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
