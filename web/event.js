import {scorePhotos} from './similarity.js'
import {convert} from './photo.js'
import QRCode from 'qrcode'
import {zipSync} from 'fflate'
import {eventFaces,referenceFace,ready} from './match.js'
import {model,rank} from './descriptor.js'
import {createHostKeys,openSearch,seal} from './private-search.js'
const el=id=>document.getElementById(id)
const tell=s=>el('status').textContent=s
const reveal=(...ids)=>ids.forEach(id=>el(id).hidden=false)
const auth=Object.fromEntries(new URLSearchParams(location.hash.slice(1)))
const selected=new Set(),images=new Map()
const link=({event,secret})=>location.origin+'/event.html#'+new URLSearchParams({event,secret})
let busy=false,request=null,hostPublicKey
function resetSelection(){
  request=null
  selected.clear()
  el('matchNote').textContent=''
  resetRanking()
  el('guestPreview').hidden=true
  el('links').hidden=true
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
    el('links').hidden=true
    tell('')
    try{await fn(e)}catch(err){tell(err.message||'Try again.')}finally{busy=false}
  }
}
async function api(action,body={}){
  const res=await fetch('/api/event',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({event:auth.event,secret:auth.secret,action,...body})})
  if(!res.ok)throw new Error((await res.json().catch(()=>({}))).error||'Could not reach event storage.')
  return action==='photo'?res.blob():res.json()
}
function displayLink(data,message){
  el('url').value=link(data)
  el('lineNote').hidden=!data.line
  el('lineNote').textContent=data.line?'Guests can text JOIN with this link to '+data.line+(data.sandbox?' (test phone only).':'.'):''
  el('kind').textContent=message
  QRCode.toCanvas(el('qr'),el('url').value,{width:240,margin:4})
  el('saveQR').onclick=()=>saveFile(el('qr').toDataURL(),'FindMe-invite.png')
  el('copy').textContent='Copy link'
  reveal('links')
  el('links').scrollIntoView({block:'nearest'})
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
  el('share').disabled=!selected.size
  el('remove').disabled=!selected.size
  const label=renewing()?'Renew gallery for '+request.label:request?'Approve for '+request.label:'Share selection'
  el('share').textContent=label+' ('+selected.size+') ↗'
  for(const [id,{tile}] of images)tile.setAttribute('aria-pressed',String(selected.has(id)))
}
async function view(){
  const event=await api('view')
  const host=event.role==='host'
  el('title').textContent=event.name
  el('description').textContent={
    invite:'Add a selfie to find your photos. Your organiser will review the matches.',
    guest:event.photos.length?'Your host has shared these photos.':event.until?'Your selection is no longer available.':'Waiting for host review. This page checks for photos every 15 seconds for 10 minutes.',
    host:'Your private host page',gallery:'Your private selection. Tap a photo to save it.'}[event.role]
  if(event.role==='invite'){
    if(!event.pub||!crypto.subtle){
      el('description').textContent=event.pub
        ?'Open this invite in a browser that supports secure connections to use your selfie.'
        :'Ask the organiser to open Invite guests again. Then refresh this page to add your selfie.'
      return
    }
    if(event.line){
      const join='JOIN '+auth.event+'.'+auth.secret
      const hint='Send the JOIN message to '+event.line+' for a private selfie link. Keep photos out of chat.'
      el('sms').href='sms:'+event.line+'?body='+encodeURIComponent(join)
      el('smsHint').textContent=(event.sandbox?'Test phone only. ':'')+hint
      el('copyJoin').onclick=async()=>{
        try{
          await navigator.clipboard.writeText(join)
          el('smsHint').textContent='Copied. '+hint
        }catch{
          const field=el('joinFallback')
          field.value=join
          field.hidden=false
          field.select()
          el('smsHint').textContent='Copy the selected text. '+hint
        }
      }
      reveal('byText')
    }
    hostPublicKey=event.pub
    reveal('request')
    return
  }
  if(event.role==='guest'){
    reveal('guest')
    if(event.searchUntil)el('description').textContent+=event.searchUntil>Date.now()?
      ' Matching access ends at '+new Date(event.searchUntil).toLocaleTimeString()+'.':
      ' Matching expired. The host can still select photos manually.'
    if(!event.photos.length&&!event.until)watchRequest()
  }
  if(host){
    el('requests').replaceChildren()
    reveal('host','danger','review')
    reveal('add')
  }
  if(event.role==='upload'){el('description').textContent='This upload link is no longer available.';return}
  tell(event.photos.length?'Loading photos…':'')
  reveal('panel')
  el('expiry').textContent='Access ends '+new Date(event.until||event.expires).toLocaleString()+'.'
  el('heading').textContent=host?'Review photos':'Your photos'
  el('count').textContent=event.photos.length+(event.photos.length===1?' photo':' photos')
  el('grid').replaceChildren()
  for(const image of images.values()){
    image.faces?.forEach(v=>v.fill(0))
    URL.revokeObjectURL(image.url)
  }
  images.clear()
  resetSelection()
  el('download').hidden=true
  if(!event.photos.length)el('grid').textContent='No photos yet.'
  for(const id of event.photos){
    const tile=document.createElement(host?'button':'a')
    const blob=await api('photo',{id})
    const url=URL.createObjectURL(blob)
    const img=new Image()
    img.alt='Photo '+(images.size+1)
    img.src=url
    tile.append(img)
    if(host)tile.disabled=true
    if(host)tile.onclick=()=>{
      if(busy)return
      selected.has(id)?selected.delete(id):selected.add(id)
      update()
      el('links').hidden=true
    }
    else{tile.href=url;tile.download='FindMe-'+(images.size+1)+'.jpg'}
    images.set(id,{tile,url,blob})
    el('grid').append(tile)
  }
  tell('')
  if(host){
    for(const {tile} of images.values())tile.disabled=false
    el('compare').hidden=images.size<2||!event.groupChecks
    el('group').disabled=false
    el('groupNote').textContent='Luxor compares scores only. Your photos and face data stay out of this check.'
    renderRequests(event.requests)
    update()
  }
  el('download').hidden=host||!event.photos.length
  if(event.role==='guest')el('panel').hidden=!event.photos.length
}
action('create',async e=>{
  const result=await api('create',Object.fromEntries(new FormData(e.target)))
  enter(result)
},'onsubmit')
el('files').onchange=()=>el('filename').textContent=el('files').files.length+' selected'
action('add',async e=>{
  const files=Array.from(el('files').files)
  if(files.length>30)throw new Error('Choose up to 30 photos.')
  let n=0
  try{
    for(const file of files){
      tell('Uploading '+(n+1)+' of '+files.length+'…')
      await api('upload',{jpeg:await convert(file),consent:true})
      n++
    }
    tell(n+' uploaded.')
  }catch(err){tell(n+' uploaded. '+err.message)}
  e.target.reset()
  el('filename').textContent='Select photos'
  if(!el('host').hidden)await view()
},'onsubmit')
action('refresh',view)
action('group',async()=>{
  const note=el('groupNote')
  const tiles=Array.from(images.values(),entry=>entry.tile)
  note.textContent='Checking similar shots…'
  try{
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
    if(!confirm('Have you verified '+request.label+' in person and checked every selected photo? '+effect))return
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
    await suggest([await referenceFace(url)])
  }finally{URL.revokeObjectURL(url)}
},'onchange')
function resetRanking(){
  for(const {tile} of images.values()){
    tile.querySelector('.suggestion')?.remove()
    el('grid').append(tile)
  }
}
async function suggest(queries){
  try{
    if(!images.size)throw new Error('Add event photos first.')
    selected.clear()
    update()
    resetRanking()
    await ready()
    const assets=[]
    for(const [id,img] of images){
      const progress='Checking '+(assets.length+1)+' of '+images.size+'…'
      tell(progress)
      el('matchNote').textContent=progress
      img.faces??=await eventFaces(img.url)
      assets.push({id,faces:img.faces})
    }
    const hits=rank({model,queries,assets})
    for(const {id} of hits.slice().reverse()){
      const {tile}=images.get(id)
      const label=document.createElement('span')
      label.className='suggestion'
      label.textContent='Possible match'
      tile.append(label)
      el('grid').prepend(tile)
    }
    el('grid').scrollTop=0
    const note=hits.length?hits.length+' suggested. Tap each correct photo to select it.':'No close matches. Check the album manually.'
    el('matchNote').textContent=note
    tell(note)
  }finally{queries.forEach(q=>q.fill(0))}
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
  const heading=document.createElement('h2')
  heading.textContent='Guest requests ('+items.length+')'
  list.replaceChildren(heading)
  for(const entry of items){
    const b=document.createElement('button'),detail=document.createElement('small')
    b.textContent=entry.label
    detail.textContent=entry.shared?'Shared':entry.renewalPhotos?'Gallery expired':entry.search?'Private search':entry.expired?'Search expired':'Manual'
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
        update()
        el('panel').scrollIntoView({behavior:'smooth',block:'nearest'})
      }catch(e){tell(e.message)}
      finally{busy=false}
    }
  }
}
action('guestLink',async()=>{
  if(!crypto.subtle)throw new Error('Open this page over HTTPS to create a private selfie invite.')
  const keys=await createHostKeys(auth)
  displayLink(await api('invite',{keys}),'Guests can request photos here. Only share this QR with attendees.')
})
action('suggest',async()=>{
  try{
    const {keys,search}=await api('search',{id:request.id})
    await suggest(await openSearch(auth,keys,search))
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
el('face2').onchange=()=>{
  const chosen=!!el('face2').files.length
  el('secondName').textContent=chosen?'Change second selfie':'Add a second selfie'
  el('removeSecond').hidden=!chosen
  el('permission').checked=false
}
el('removeSecond').onclick=()=>{el('face2').value='';el('face2').onchange()}
el('face').onchange=()=>{
  const chosen=!!el('face').files.length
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
    enter(result)
  }finally{
    queries.forEach(q=>q.fill(0))
    controls.forEach(c=>c.disabled=false)
  }
},'onsubmit')
function watchRequest(){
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
      if(data.photos.length || data.until){
        clearInterval(timer)
        location.reload()
      }
    }catch(err){
      clearInterval(timer)
      tell(err.message)
    }finally{busy=false}
  },15000)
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
  for(const {blob:file} of images.values()){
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
else reveal('create')
