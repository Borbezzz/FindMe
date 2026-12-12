import { cp, rm, mkdir, readdir } from 'node:fs/promises'
const api = 'node_modules/@vladmandic/face-api'
await rm('dist', {recursive:true, force:true})
await cp('web','dist',{recursive:true})
await mkdir('dist/models')
await cp(api+'/dist/face-api.js','dist/face-api.js')
await cp(api+'/LICENSE','dist/face-api-LICENSE.txt')
for(const file of await readdir(api+'/model')){
  if(/^(ssd_mobilenetv1|face_landmark_68_model|face_recognition_model)/.test(file))
    await cp(api+'/model/'+file,'dist/models/'+file)
}
