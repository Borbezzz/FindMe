import {cutoff,distance} from './descriptor.js'
export {cutoff}
// Similarity is a suggestion. The host independently checks a guest's identity.
export function matches(selfie,candidates){
  return candidates.some(face=>distance(selfie,face)<cutoff)
}

let loading
async function load(){
  if(!window.faceapi) await new Promise((resolve,reject)=>{
    const s = document.createElement('script')
    s.src='/face-api.js'
    s.onload=resolve
    s.onerror=reject
    document.head.append(s)
  })
  const {tf,nets}=window.faceapi
  // Use hardware acceleration where available. CPU also works on machines without WebGL.
  if(!document.createElement('canvas').getContext('webgl2') ||
     !await tf.setBackend('webgl').catch(()=>false)) await tf.setBackend('cpu')
  await tf.ready()
  await Promise.all([nets.ssdMobilenetv1,nets.faceLandmark68Net,nets.faceRecognitionNet].map(n=>n.loadFromUri('/models')))
}
export function ready(){
  return loading ??= load().catch(e=>{loading=null; throw e})
}
async function decode(url,preview){
  const img=new Image()
  img.src=url
  await img.decode()
  const c=document.createElement('canvas')
  const k=Math.min(1,1200/Math.max(img.width,img.height))
  c.width=Math.max(1,Math.floor(img.width*k))
  c.height=Math.max(1,Math.floor(img.height*k))
  c.getContext('2d').drawImage(img,0,0,c.width,c.height)
  img.removeAttribute("src")
  preview?.(c)
  return c
}
async function detect(c){
  const api=window.faceapi
  const results=await api.detectAllFaces(c,new api.SsdMobilenetv1Options({minConfidence:.48,maxResults:30})).withFaceLandmarks().withFaceDescriptors()
  return results
}

export async function canvasFaces(c){
  return (await detect(c)).map(r=>r.descriptor)
}
export async function faces(url,preview){
  return canvasFaces(await decode(url,preview))
}

// Check exposure and fine detail on the face crop, not the background.
// Conservative retry thresholds. This is neither liveness nor an identity check.
export function quality({box,score},c){
  if(score<.75||Math.min(box.width,box.height)<90)return 'Move closer and face the camera.'
  const t=document.createElement('canvas')
  t.width=t.height=112
  const ctx=t.getContext('2d')
  ctx.drawImage(c,box.x,box.y,box.width,box.height,0,0,112,112)
  const px=ctx.getImageData(0,0,112,112).data
  const y=new Float32Array(112*112)
  let light=0,edges=0
  for(let i=0;i<y.length;i++){
    y[i]=.299*px[4*i]+.587*px[4*i+1]+.114*px[4*i+2]
    light+=y[i]
  }
  if(light/y.length<20||light/y.length>242)return 'Try even lighting with no bright window behind you.'
  for(let row=8;row<104;row++)for(let col=8;col<104;col++){
    const i=row*112+col
    edges+=(4*y[i]-y[i-1]-y[i+1]-y[i-112]-y[i+112])**2
  }
  if(edges/(96*96)<8)return 'The face looks blurry. Hold still or choose a sharper selfie.'
}
export async function referenceFace(url){
  const c=await decode(url)
  const detections=await detect(c)
  if(detections.length!==1)throw new Error('Use a selfie with one clear face or request manual selection.')
  const problem=quality(detections[0].detection,c)
  if(problem)throw new Error(problem)
  return detections[0].descriptor
}

// A second pass on overlapping crops enlarges distant faces in group shots.
export async function eventFaces(url){
  const c=await decode(url)
  const found=await detect(c)
  const out=found.map(r=>r.descriptor)
  if(Math.max(c.width,c.height)>=800 && !found.some(r=>r.detection.box.width>c.width*.55)){
    const t=document.createElement('canvas')
    t.width=Math.ceil(c.width*.62)
    t.height=Math.ceil(c.height*.62)
    const ctx=t.getContext('2d')
    for(const x of [0,c.width-t.width])for(const y of [0,c.height-t.height]){
      ctx.drawImage(c,-x,-y)
      for(const r of await detect(t)){
        if(r.detection.score>=.7)out.push(r.descriptor)
      }
    }
  }
  return out
}
