import {faces,matches,ready} from './match.js'
const el=id=>document.getElementById(id)
const tell=s=>el('status').textContent=s
const reveal=(...ids)=>ids.forEach(id=>el(id).hidden=false)
const auth=Object.fromEntries(new URLSearchParams(location.hash.slice(1)))
const selected=new Set(),images=new Map()
const link=({event,secret})=>location.origin+'/event.html#'+new URLSearchParams({event,secret})
let busy=false
function action(id,fn,ev='onclick'){
  el(id)[ev]=async e=>{
    if(ev==='onsubmit')e.preventDefault()
    if(busy)return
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
  el('kind').textContent=message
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
  el('share').textContent='Share selection ('+selected.size+') ↗'
  for(const [id,{tile}] of images)tile.setAttribute('aria-pressed',String(selected.has(id)))
}
async function view(){
  const event=await api('view')
  const host=event.role==='host'
  el('title').textContent=event.name
  el('description').textContent={host:'Your private host page',upload:'Send photos to the host. This link only accepts uploads.',gallery:'Your private selection. Tap a photo to save it.'}[event.role]
  if(host){
    reveal('host','danger','review')
    el('invite').onclick=()=>displayLink({event:auth.event,secret:event.contributor},'Anyone with this link can contribute photos.')
  }
  if(event.role!=='gallery')reveal('add')
  if(event.role==='upload')return
  reveal('panel')
  el('expiry').textContent='Access ends '+new Date(event.expires).toLocaleString()+'.'
  el('heading').textContent=host?'Review photos':'Your photos'
  el('count').textContent=event.photos.length+' photos'
  el('grid').replaceChildren()
  for(const image of images.values())URL.revokeObjectURL(image.url)
  images.clear()
  selected.clear()
  if(!event.photos.length)el('grid').textContent='No photos yet.'
  for(const id of event.photos){
    const tile=document.createElement(host?'button':'a')
    const url=URL.createObjectURL(await api('photo',{id}))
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
    images.set(id,{tile,url})
    el('grid').append(tile)
  }
  if(host)update()
}
action('create',async e=>{
  const result=await api('create',Object.fromEntries(new FormData(e.target)))
  location.replace(link(result))
  location.reload()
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
  const result=await api('share',{photos:[...selected]})
  displayLink(result,'Anyone with this link can see the selected photos until '+new Date(result.expires).toLocaleTimeString()+'.')
})
action('query',async e=>{
  if(!images.size)throw new Error('Add event photos first.')
  const file=e.target.files[0]
  if(!file)return
  e.target.value=''
  if(!confirm('Did the guest agree to use this selfie for matching?'))return
  selected.clear()
  update()
  const url=URL.createObjectURL(file)
  try{
    tell('Checking the selfie…')
    await ready()
    const q=await faces(url)
    if(q.length!==1)throw new Error('Choose a selfie with one clear face.')
    let i=0
    for(const [id,img] of images){
      tell('Checking '+(++i)+' of '+images.size+'…')
      if(matches(q[0],await faces(img.url)))selected.add(id)
    }
    update()
    tell(selected.size+' suggested. Check every selection before sharing.')
  }finally{URL.revokeObjectURL(url)}
},'onchange')
action('revoke',async()=>{
  if(!confirm('Disable all gallery and contribution links?'))return
  await api('revoke')
  await view()
  tell('Previous links revoked.')
})
action('delete',async()=>{
  if(!confirm('Permanently delete this event and all uploaded photos?'))return
  await api('delete')
  location.replace('/')
})
if(auth.event&&auth.secret)view().catch(e=>tell(e.message))
else reveal('create')
