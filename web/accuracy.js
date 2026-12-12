import './analytics.js'
import {convert} from './photo.js'
import {eventFaces,ready,referenceFace} from './match.js'
import {model,rank} from './descriptor.js'

const el=id=>document.getElementById(id)
const tell=s=>el('status').textContent=s
const files=id=>Array.from(el(id).files)
const pct=(num,den)=>den?(100*num/den).toFixed(1)+'%':'No suggestions'
const render=(label,queries,assets,count)=>{
  const hits=rank({model,queries,assets})
  const correct=hits.filter(hit=>hit.id<count).length
  const title=document.createElement('h3'),summary=document.createElement('p'),metrics=document.createElement('p')
  title.textContent=label
  summary.textContent=correct+' found · '+(count-correct)+' missed · '+(hits.length-correct)+' incorrect'
  metrics.textContent='Precision — '+pct(correct,hits.length)+' · Recall — '+pct(correct,count)
  el('report').append(title,summary,metrics)
}
async function read(file,fn){
  const url=URL.createObjectURL(file)
  try{return await fn(url)}finally{URL.revokeObjectURL(url)}
}
for(const input of document.querySelectorAll('input[type=file]')){
  input.onchange=()=>{
    input.parentNode.querySelector('small').textContent=input.files.length+' selected'
    el('panel').hidden=true
    el('measure').querySelector('[type=checkbox]').checked=false
    tell('')
  }
}
el('measure').onsubmit=async e=>{
  e.preventDefault()
  const refs=files('refs'),positive=files('present'),album=positive.concat(files('absent'))
  const all=refs.concat(album)
  if(refs.length>2||album.length>30)return tell('Use at most two selfies and 30 photos.')
  if(all.some(f=>f.size>15*1024*1024||!/^image\/(png|jpeg|webp)$/.test(f.type)))return tell('Choose JPG, PNG or WebP under 15 MB.')
  const controls=document.querySelectorAll('#measure input,#measure button')
  controls.forEach(c=>c.disabled=true)
  const queries=[],assets=[]
  el('panel').hidden=true
  el('report').replaceChildren()
  try{
    tell('Checking for repeated files…')
    const seen=new Set()
    for(const file of all){
      const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())).join(',')
      if(seen.has(hash))throw new Error('A file appears twice. Choose different photos for each set.')
      seen.add(hash)
    }
    tell('Checking the selfies…')
    await ready()
    for(const f of refs)queries.push(await read(f,referenceFace))
    rank({model,queries,assets})
    const start=performance.now()
    for(const [id,f] of album.entries()){
      tell('Checking '+(id+1)+' of '+album.length+'…')
      const jpeg=await convert(f)
      const data=Uint8Array.from(atob(jpeg),c=>c.charCodeAt(0))
      assets.push({id,faces:await read(new Blob([data],{type:'image/jpeg'}),eventFaces)})
    }
    render('First selfie',queries.slice(0,1),assets,positive.length)
    if(queries.length===2)render('Both selfies',queries,assets,positive.length)
    tell(album.length+' photos checked in '+((performance.now()-start)/1000).toFixed(1)+' seconds. No face detected in '+assets.filter(a=>!a.faces.length).length+'.')
    el('panel').hidden=false
    el('panel').scrollIntoView({block:'nearest'})
  }catch(err){tell(err.message||'Could not evaluate the selected photos.')}
  finally{
    for(const q of queries)q.fill(0)
    for(const a of assets)for(const v of a.faces)v.fill(0)
    controls.forEach(c=>c.disabled=false)
  }
}
