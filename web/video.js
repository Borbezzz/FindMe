import {canvasFaces,matches} from './match.js'

const interval=2
export function timeLabel(seconds){
  return Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0')
}
export function groupTimes(times){
  const segments=[]
  for(const time of times){
    const last=segments.at(-1)
    if(last && time-last.end<=interval)last.end=time
    else segments.push({start:time,end:time})
  }
  return segments
}

function waitFor(video,event){
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(failed,12000)
    function clean(){
      clearTimeout(timer)
      video.removeEventListener(event,success)
      video.removeEventListener('error',failed)
    }
    function success(){clean();resolve()}
    function failed(){clean();reject(new Error('Could not decode video.'))}
    video.addEventListener(event,success)
    video.addEventListener('error',failed)
  })
}

export async function searchClip(url,query,stop,onFrame){
  const video=document.createElement('video')
  video.muted=true
  video.playsInline=true
  video.preload='auto'
  const times=[]
  let thumb
  try{
    const loaded=waitFor(video,'loadeddata')
    video.src=url
    await loaded
    const duration=video.duration
    if(!Number.isFinite(duration)||duration<=0||duration>60.1)
      throw new Error('Select videos up to one minute.')
    const canvas=document.createElement('canvas')
    const factor=Math.min(1,1000/Math.max(video.videoWidth,video.videoHeight))
    canvas.width=Math.round(video.videoWidth*factor)
    canvas.height=Math.round(video.videoHeight*factor)
    for(let time=0;time<duration&&!stop();time+=interval){
      if(time>0){
        const seek=waitFor(video,'seeked')
        video.currentTime=time
        await seek
      }
      onFrame(timeLabel(time))
      canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height)
      if(matches(query,await canvasFaces(canvas))){
        times.push(time)
        thumb??=canvas.toDataURL('image/jpeg',.75)
      }
      await new Promise(done=>setTimeout(done,10))
    }
    return {thumb,segments:groupTimes(times)}
  }finally{
    video.removeAttribute('src')
    video.load()
  }
}
