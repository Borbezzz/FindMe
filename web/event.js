import QRCode from 'qrcode'
import {zipSync} from 'fflate'
import {faces,matches,ready} from './match.js'
const el=id=>document.getElementById(id)
const tell=s=>el('status').textContent=s
const reveal=(...ids)=>ids.forEach(id=>el(id).hidden=false)
const auth=Object.fromEntries(new URLSearchParams(location.hash.slice(1)))
const selected=new Set(),images=new Map()
const link=({event,secret})=>location.origin+'/event.html#'+new URLSearchParams({event,secret})
let busy=false,request=null,reference=null
function resetSelection(){
  request=null
  selected.clear()
  if(reference)URL.revokeObjectURL(reference)
  reference=null
  el('reference').removeAttribute('src')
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
  return ['photo','reference'].includes(action)?res.blob():res.json()
}
function displayLink(data,message){
  el('url').value=link(data)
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
function update(){
  el('share').disabled=!selected.size
  el('remove').disabled=!selected.size
  el('share').textContent=(request?'Approve for '+request.label:'Share selection')+' ('+selected.size+') ↗'
  for(const [id,{tile}] of images)tile.setAttribute('aria-pressed',String(selected.has(id)))
}
async function view(){
  const event=await api('view')
  const host=event.role==='host'
  el('title').textContent=event.name
  el('description').textContent={
    invite:'Request your photos from the host.',
    guest:event.photos.length?'Your host has shared these photos.':event.until?'Your selection is no longer available.':'Waiting for host review. This page checks for photos every 15 seconds for 10 minutes.',
    host:'Your private host page',upload:'Send photos to the host. This link only accepts uploads.',gallery:'Your private selection. Tap a photo to save it.'}[event.role]
  if(event.role==='invite'){reveal('request');return}
  if(event.role==='guest'){
    reveal('guest')
    if(!event.photos.length&&!event.until)watchRequest()
  }
  if(host){
    renderRequests(event.requests)
    reveal('host','danger','review')
    el('invite').onclick=()=>displayLink({event:auth.event,secret:event.contributor},'Anyone with this link can contribute photos.')
  }
  if(host||event.role==='upload')reveal('add')
  if(event.role==='upload')return
  tell(event.photos.length?'Loading photos…':'')
  reveal('panel')
  el('expiry').textContent='Access ends '+new Date(event.until||event.expires).toLocaleString()+'.'
  el('heading').textContent=host?'Review photos':'Your photos'
  el('count').textContent=event.photos.length+(event.photos.length===1?' photo':' photos')
  el('grid').replaceChildren()
  for(const image of images.values())URL.revokeObjectURL(image.url)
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
  if(host)update()
  el('download').hidden=host||!event.photos.length
  if(event.role==='guest')el('panel').hidden=!event.photos.length
}
action('create',async e=>{
  const result=await api('create',Object.fromEntries(new FormData(e.target)))
  enter(result)
},'onsubmit')
el('files').onchange=()=>el('filename').textContent=el('files').files.length+' selected'
async function convert(file){
  if(file.size>15*1024*1024||!['image/png','image/jpeg','image/webp'].includes(file.type))throw new Error('Choose JPG, PNG or WebP under 15 MB.')
  const image=await createImageBitmap(file)
  const ratio=Math.min(1,1800/Math.max(image.width,image.height))
  const canvas=document.createElement('canvas')
  canvas.width=image.width*ratio
  canvas.height=image.height*ratio
  canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height)
  image.close()
  const jpeg=canvas.toDataURL('image/jpeg',.87).split(',')[1]
  if(jpeg.length>4000000)throw new Error('Photo too large. Try a smaller file.')
  return jpeg
}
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
action('share',async()=>{
  if(request){
    if(!confirm('Have you verified '+request.label+' in person and checked every selected photo? This replaces any previous selection.'))return
    await api('approve',{id:request.id,photos:[...selected],verified:true})
    await view()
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
  try{await suggest(url)}finally{URL.revokeObjectURL(url)}
},'onchange')
async function suggest(url){
  if(!images.size)throw new Error('Add event photos first.')
  selected.clear()
  update()
  tell('Checking the selfie…')
  await ready()
  const q=await faces(url)
  if(q.length!==1)throw new Error('Choose a selfie with one clear face or select photos manually.')
  let i=0
  const picks=[]
  for(const [id,img] of images){
    tell('Checking '+(++i)+' of '+images.size+'…')
    if(matches(q[0],await faces(img.url)))picks.push(id)
  }
  picks.forEach(id=>selected.add(id))
  update()
  tell(selected.size+' suggested. Check every selection before sharing.')
}
action('revoke',async()=>{
  if(!confirm('Cancel all requests, remove their selfies and disable guest, gallery and upload links?'))return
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
    detail.textContent=entry.shared?'Shared':entry.selfie?'Selfie':'Manual'
    b.append(detail)
    list.append(b)
    b.onclick=async()=>{
      if(busy)return tell('Finish loading photos first.')
      busy=true
      resetSelection()
      tell('')
      try{
        if(entry.selfie)reference=URL.createObjectURL(await api('reference',{id:entry.id}))
        request=entry
        b.setAttribute('aria-pressed','true')
        el('reference').hidden=el('suggest').hidden=!reference
        if(reference)el('reference').src=reference
        el('person').textContent='Review for '+entry.label
        reveal('guestPreview')
        update()
        el('panel').scrollIntoView({behavior:'smooth',block:'nearest'})
      }catch(e){tell(e.message)}
      finally{busy=false}
    }
  }
}
action('guestLink',async()=>displayLink(await api('invite'),'Guests can request photos here. Only share this QR with attendees.'))
action('suggest',()=>suggest(reference))
action('dismiss',async()=>{
  if(!confirm('Remove this request, its selfie and access to the selection?'))return
  await api('dismiss',{id:request.id})
  await view()
})
action('remove',async()=>{
  if(!confirm('Permanently remove the selected photos from the event and every shared gallery?'))return
  await api('remove',{photos:[...selected]})
  await view()
})
action('clear',resetSelection)
el('face').onchange=()=>{
  const chosen=el('face').files.length>0
  el('agree').hidden=el('clearFace').hidden=!chosen
  el('permission').required=chosen
  el('permission').checked=false
  el('faceName').textContent=chosen?'Change your selfie':'Add an optional selfie'
}
el('clearFace').onclick=()=>{el('face').value='';el('face').onchange()}
action('request',async()=>{
  const file=el('face').files[0]
  let jpeg
  if(file){
    tell('Checking your selfie locally…')
    const url=URL.createObjectURL(file)
    try{
      await ready()
      if((await faces(url)).length!==1)throw new Error('Use a photo with one clear face or remove the selfie.')
      jpeg=await convert(file)
    }finally{URL.revokeObjectURL(url)}
  }
  enter(await api('request',{label:el('label').value,jpeg,consent:el('permission').checked}))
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
