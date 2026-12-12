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

import {build} from 'esbuild'
for(const font of ['newsreader','dm-sans']){
  const path='node_modules/@fontsource-variable/'+font+'/'
  await cp(path+'files/'+font+'-latin-wght-normal.woff2','dist/'+font+'.woff2')
  await cp(path+'LICENSE','dist/'+font+'-LICENSE.txt')
}
await build({
  entryPoints:{cover:'components/chromatic-image-demo.tsx',event:'web/event.js',metrics:'web/metrics.js'},
  outdir:'dist',format:'esm',bundle:true,jsx:'automatic',minify:true,
  define:{
    'process.env.NODE_ENV':'"production"',
    'process.env.VERCEL_ENV':JSON.stringify(process.env.VERCEL_ENV ?? 'development')
  }
})
