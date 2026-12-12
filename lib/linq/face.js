// Only for a consenting direct message. Browser requests still run locally.
import {join} from 'node:path'
import sharp from 'sharp'
import face from '@vladmandic/face-api/dist/face-api.node-wasm.js'

let loading
async function load(){
  const {tf,nets}=face
  if(!await tf.setBackend('wasm'))throw Error('backend_unavailable')
  await tf.ready()
  const dir=join(process.cwd(),'node_modules/@vladmandic/face-api/model')
  await Promise.all([nets.ssdMobilenetv1,nets.faceLandmark68Net,nets.faceRecognitionNet].map(n=>n.loadFromDisk(dir)))
}
export async function readFace(bytes){
  await (loading??=load().catch(e=>{loading=null;throw e}))
  const input=sharp(bytes,{limitInputPixels:25000000,failOn:'error'})
  const meta=await input.metadata().catch(()=>null)
  if(!meta||!['jpeg','png'].includes(meta.format)||meta.pages>1)return null
  const {data,info}=await input.rotate().resize(1200,1200,{fit:'inside',withoutEnlargement:true})
    .removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true})
  const tensor=face.tf.tensor3d(new Uint8Array(data.buffer,data.byteOffset,data.length),[info.height,info.width,3],'int32')
  try{
    const found=await face.detectAllFaces(tensor,new face.SsdMobilenetv1Options({minConfidence:.48,maxResults:30}))
      .withFaceLandmarks().withFaceDescriptors()
    const d=found[0]?.detection
    if(found.length===1&&d.score>=.75&&Math.min(d.box.width,d.box.height)>=90)return found[0].descriptor
    for(const f of found)f.descriptor.fill(0)
    return null
  }finally{tensor.dispose();data.fill(0)}
}
