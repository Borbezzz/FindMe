// Same model and preprocessing at both ends. Never mix model versions.
export const model = 'findme-faceapi-128-v1'
export const cutoff = 0.42
export const selfiePairCutoff = 0.51
export function distance(a,b){
  if(!a?.length || a.length!==b?.length)return Infinity
  let sum=0
  for(let i=0;i<a.length;i++)sum+=(a[i]-b[i])**2
  return Number.isFinite(sum)?Math.sqrt(sum):Infinity
}
export function validFace(a){
  return (Array.isArray(a)||a instanceof Float32Array) && a.length===128 &&
    a.every(x=>Number.isFinite(x)&&Math.abs(x)<=5) && Math.hypot(...a)>0
}
export function checkQueries(queries){
  if(!Array.isArray(queries)||![1,2].includes(queries.length)||!queries.every(validFace))
    throw new Error('Invalid face measurements. Try another selfie.')
  if(queries.length===2&&distance(...queries)>=selfiePairCutoff)
    throw new Error('The two selfies differ too much. Try a clearer second photo or remove it.')
}
export function rank({model:version,queries,assets}){
  if(version!==model)throw new Error('Incompatible face model. Request a new search.')
  checkQueries(queries)
  const results=new Map()
  for(const {id,faces} of assets){
    for(const face of faces){
      if(!validFace(face))continue
      // Both references must be compared with the same person in a group.
      const score=queries.reduce((sum,q)=>sum+distance(q,face),0)/queries.length
      if(score<(results.get(id)??cutoff))results.set(id,score)
    }
  }
  return Array.from(results,([id,distance])=>({id,distance})).sort((a,b)=>a.distance-b.distance)
}
