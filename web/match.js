// Never treat similarity as proof of identity.
export const cutoff = 0.51
export function matches(selfie, candidates) {
  return candidates.some(face => face.length === selfie.length && face.length > 0 &&
    Math.sqrt(face.reduce((sum,x,i)=> sum+(x-selfie[i])**2,0)) < cutoff)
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
export async function faces(url,preview){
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
  return canvasFaces(c)
}
export async function canvasFaces(c){
  const api=window.faceapi
  const results=await api.detectAllFaces(c,new api.SsdMobilenetv1Options({minConfidence:.48,maxResults:30})).withFaceLandmarks().withFaceDescriptors()
  return results.map(r=>r.descriptor)
}
