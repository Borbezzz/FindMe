import {randomUUID} from 'node:crypto'

// Run fixed code in a disposable Luxor guest, with only bounded scores on stdin.
// Require every pair within a group to be close to avoid chaining dissimilar shots.
export function groupShots({contrast,differences}) {
  const groups=[]
  const order=contrast.map((_,i)=>i).sort((a,b)=>contrast[b]-contrast[a]||a-b)
  for(const i of order){
    const match=groups.find(group=>group.every(j=>{
      const n=Math.max(i,j)
      return differences[n*(n-1)/2+Math.min(i,j)]<=8
    }))
    if(match)match.push(i)
    else groups.push([i])
  }
  return groups.filter(group=>group.length>1)
}

export function validScores(scores,n) {
  const valid=(v,count)=>Array.isArray(v)&&v.length===count&&v.every(x=>Number.isInteger(x)&&x>=0&&x<=255)
  return Number.isInteger(n)&&n>=2&&n<=30&&valid(scores?.contrast,n)&&valid(scores?.differences,n*(n-1)/2)
}

const script = 'const input=JSON.parse(require("node:fs").readFileSync(0,"utf8"));'+
  'process.stdout.write(JSON.stringify(('+groupShots.toString()+')(input)))'

async function clientFor(apiKey) {
  const {LuxorSandbox}=await import('@luxorai/sandbox')
  return new LuxorSandbox({apiKey,timeoutMs:10000,warningHandler:null})
}

export const groupingEnabled = env=>env.LUXOR_GROUPS_ENABLED==='true'&&/^(lx_|tk_)/.test(env.LUXOR_API_KEY||'')

export async function findGroups({contrast,differences},env=process.env,connect=clientFor) {
  if(!groupingEnabled(env)||!validScores({contrast,differences},contrast?.length))throw Error('groups_disabled')
  const client=await connect(env.LUXOR_API_KEY)
  let session
  try {
    session=await client.create({name:'findme-shots-'+randomUUID(),cpuCores:1,memoryMb:512,
      allowInbound:false,allowOutbound:false,disableTailnet:true,disableStorageDefaults:true,
      volumes:[],storageMounts:[],sticky:false,maxDurationMs:45000,pauseRetentionMs:1,enableOpenCode:false,waitReady:false})
    await session.waitReady(20000)
    const input=Buffer.from(JSON.stringify({contrast,differences}))
    const output=await session.run(['node','-e',script],{
      stdin:new ReadableStream({start(controller){controller.enqueue(input);controller.close()}}),
      withSecrets:false,timeoutMs:8000,signal:AbortSignal.timeout(10000)
    })
    if(output.exitCode!==0||output.signal||output.timedOut||output.stderr?.length||output.stdout?.length>1024)
      throw Error('groups_unavailable')
    const groups=JSON.parse(new TextDecoder().decode(output.stdout))
    const used=new Set()
    if(!Array.isArray(groups)||groups.some(g=>!Array.isArray(g)||g.length<2||g.some(i=>{
      if(!Number.isInteger(i)||i<0||i>=contrast.length||used.has(i))return true
      used.add(i)
      return false
    })))throw Error('invalid_groups')
    return groups
  } catch(error) {
    session??=error?.session
    throw Error('groups_unavailable')
  } finally {
    try { if(session)await session.close() }
    finally { await client.close() }
  }
}
