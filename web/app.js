import {ready, faces, matches} from './match.js'
const el=id=>document.getElementById(id)
const tell=msg=>el('status').textContent=msg
const fileItem=file=>({url:URL.createObjectURL(file),name:file.name})
let photos=[],selfie
el('reset').onclick=()=>location.reload()
el('privacy').onclick=()=>el('info').showModal()
const initialGrid=el('panel').innerHTML

function show(items,found=false){
  const grid=el('grid')
  grid.className='grid'
  grid.replaceChildren()
  el('panelTitle').textContent=found?'Your matches':'Event photos'
  el('count').textContent=items.length+' / '+photos.length
  el('caption').textContent=items.length?'Select a photo to open it':'No matches. Try a clearer selfie.'
  el('note').textContent=found?'Results':'Album'
  for(const item of items){
    const b=document.createElement('button'),img=new Image()
    img.src=item.url
    img.alt=item.name
    img.loading='lazy'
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
for(const id of ['album','selfie']) el(id).onchange=e=>{
  const files=Array.from(e.target.files)
  if(!files.length)return
  e.target.value=''
  if(files.length>30 || files.some(f=>f.size>15*1024*1024 || !/^image\/(jpeg|png|webp)$/.test(f.type)))
    return tell('Pick up to 30 JPG, PNG or WebP images, each under 15 MB. Your previous selection is unchanged.')
  el('consent').checked=false
  tell('')
  if(id==='album'){
    photos.forEach(p=>URL.revokeObjectURL(p.url))
    photos=files.map(fileItem)
    el('albumTitle').textContent=photos.length+' event photo'+(photos.length===1?'':'s')
    el('albumDetail').textContent='Choose a different album'
  }else{
    if(selfie)URL.revokeObjectURL(selfie.url)
    selfie=fileItem(files[0])
    el('avatar').src=selfie.url
    el('avatar').hidden=false
    el('selfieTitle').textContent='Change your selfie'
  }
  if(photos.length)show(photos)
  else el('panel').innerHTML=initialGrid
}

async function samples(){
  const image=new Image()
  image.src='/sample.png'
  await image.decode()
  return Array.from({length:4},(_,i)=>{
    const c=document.createElement('canvas')
    c.width=image.width/2
    c.height=image.height/2
    c.getContext('2d').drawImage(image,-c.width*(i%2),-c.height*Math.floor(i/2))
    return {url:c.toDataURL('image/jpeg',.94),name:'studio-'+i+'.jpg'}
  })
}
async function run(demo){
  if(!demo){
    if(!photos.length||!selfie)return tell('Add event photos and a selfie first.')
    if(!el('consent').checked)return tell('Please check that everyone pictured agrees before matching.')
  }
  const controls=document.querySelectorAll('input,#search,#demo')
  controls.forEach(c=>c.disabled=true)
  try{
    if(demo){
      const [subject,...album]=await samples()
      if(selfie)URL.revokeObjectURL(selfie.url)
      photos.forEach(p=>URL.revokeObjectURL(p.url))
      photos=album
      selfie=subject
      el('avatar').hidden=false
      el('avatar').src=subject.url
      el('selfieTitle').textContent='Sample selfie'
      el('albumTitle').textContent='3 sample photos'
      el('consent').checked=false
    }
    show(photos)
    tell('Loading the face model on this device…')
    await ready()
    tell('Checking the selfie…')
    const query=await faces(selfie.url)
    if(query.length!==1)return tell('Use a sharp selfie with exactly one face, looking at the camera.')
    const results=[]
    let skipped=0
    for(const [i,item] of photos.entries()){
      tell('Checking photo '+(i+1)+' of '+photos.length+'…')
      await new Promise(resolve=>setTimeout(resolve,15))
      try{
        if(matches(query[0],await faces(item.url)))results.push(item)
      }catch{skipped++}
    }
    show(results,true)
    tell((demo?'Sample · ':'')+results.length+' of '+photos.length+' photos matched.'+(skipped?' Could not read '+skipped+' files.':'')+' Check each result.')
    if(matchMedia('(max-width:850px)').matches)el('panel').scrollIntoView({behavior:'smooth',block:'nearest'})
  }catch(err){
    console.error(err)
    tell('Could not load the model or image. Check your connection and try another JPG.')
  }finally{controls.forEach(c=>c.disabled=false)}
}
el('search').onclick=()=>run(false)
el('demo').onclick=()=>run(true)
