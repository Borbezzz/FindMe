import {ready, faces, matches} from './match.js'
const el=id=>document.getElementById(id)
const tell=msg=>el('status').textContent=msg
const fileItem=file=>({large:file.size>6*1024*1024,url:URL.createObjectURL(file),name:file.name})
let photos=[],selfie,cancelled=false
el('stop').onclick=()=>{cancelled=true;tell('Finishing this photo…')}
el('reset').onclick=()=>location.reload()
el('privacy').onclick=()=>el('info').showModal()

function show(items,found=false){
  const grid=el('grid')
  el('panel').hidden=false
  grid.replaceChildren()
  el('panelTitle').textContent=found?'Your matches':'Event photos'
  el('count').textContent=items.length+' / '+photos.length
  el('caption').textContent=items.length?'Select a photo to open it':'No matches. Try a clearer selfie.'
  el('note').textContent=found?'Results':'Album'
  const large=items.length>12 || items.some(item=>item.large)
  if(large&&!found){
    const summary=document.createElement('p')
    summary.className='summary'
    summary.textContent=items.length+' photos ready. We’ll show matching photos as we find them. Keep this tab open.'
    grid.append(summary)
    el('caption').textContent='Local album · No uploads'
    return
  }
  for(const item of items){
    const b=document.createElement('button'),img=new Image()
    img.loading='lazy'
    img.src=item.thumb||item.url
    img.alt=item.name
    b.append(img)
    b.onclick=()=>{
      const dialog=el('preview'),a=dialog.querySelector('a')
      dialog.querySelector('img').src=item.url
      a.href=item.url
      a.download=item.name
      dialog.showModal()
    }
    grid.append(b)
  }
  grid.scrollTop=0
}
for(const id of ['album','folder','selfie']) el(id).onchange=e=>{
  const chosen=Array.from(e.target.files)
  const files=id==='folder'?chosen.filter(f=>/^image\/(jpeg|png|webp)$/.test(f.type)):chosen
  if(chosen.length&&!files.length)return tell('No JPG, PNG or WebP files in this folder.')
  if(!files.length)return
  e.target.value=''
  if(files.length>500 || files.some(f=>f.size>40*1024*1024 || !/^image\/(jpeg|png|webp)$/.test(f.type)))
    return tell('Pick up to 500 JPG, PNG or WebP images, each under 40 MB. Your previous selection is unchanged.')
  el('consent').checked=false
  tell('')
  if(id!=='selfie'){
    photos.forEach(p=>URL.revokeObjectURL(p.url))
    photos=files.map(fileItem)
    el('albumTitle').textContent=photos.length+' event photo'+(photos.length===1?'':'s')
    el('albumDetail').textContent=files.length===chosen.length?'Choose a different album':(chosen.length-files.length)+' unsupported files skipped'
  }else{
    if(selfie)URL.revokeObjectURL(selfie.url)
    selfie=fileItem(files[0])
    el('avatar').src=selfie.url
    el('avatar').hidden=false
    el('selfieTitle').textContent='Change your selfie'
  }
  if(photos.length)show(photos)
}

async function run(){
  if(!photos.length||!selfie)return tell('Add event photos and a selfie first.')
  if(!el('consent').checked)return tell('Please check that everyone pictured agrees before matching.')
  const controls=document.querySelectorAll('input,#search')
  controls.forEach(c=>c.disabled=true)
  try{
    show(photos)
    tell('Loading the face model on this device…')
    await ready()
    tell('Checking the selfie…')
    const query=await faces(selfie.url)
    if(query.length!==1)return tell('Use a sharp selfie with exactly one face, looking at the camera.')
    const results=[]
    cancelled=false
    el('working').hidden=false
    const progress=el('working').querySelector('progress')
    progress.max=photos.length
    progress.value=0
    let skipped=0
    for(const [i,item] of photos.entries()){
      if(cancelled)break
      tell('Checking photo '+(i+1)+' of '+photos.length+'…')
      await new Promise(resolve=>setTimeout(resolve,15))
      try{
        let thumb
        const found=matches(query[0],await faces(item.url,c=>{
          if(photos.length<=12&&!item.large)return
          const preview=document.createElement('canvas')
          const factor=360/Math.max(c.width,c.height)
          preview.width=Math.max(1,Math.floor(factor*c.width))
          preview.height=Math.max(1,Math.floor(factor*c.height))
          preview.getContext('2d').drawImage(c,0,0,preview.width,preview.height)
          thumb=preview.toDataURL('image/jpeg',.78)
        }))
        if(found){
          results.push({...item,thumb})
          if(photos.length>12)show(results,true)
        }
      }catch{skipped++}
      progress.value=i+1
    }
    show(results,true)
    tell((cancelled?'Stopped · ':'')+results.length+' of '+progress.value+' photos matched.'+(skipped?' Could not read '+skipped+' files.':'')+' Check each result.')
    if(matchMedia('(max-width:850px)').matches)el('panel').scrollIntoView({behavior:'smooth',block:'nearest'})
  }catch(err){
    console.error(err)
    tell('Could not load the model or image. Check your connection and try another JPG.')
  }finally{el('working').hidden=true;controls.forEach(c=>c.disabled=false)}
}
el('search').onclick=run
