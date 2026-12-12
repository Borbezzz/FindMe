// Keep pixels on the host device. Only rounded differences and sharpness scores
// are needed to group similar shots. No face model, IDs or filenames.
export function comparison(frames) {
  const contrast = [], differences = []
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i]
    let edges = 0
    for (let k = 0; k < frame.length; k++) {
      if (k % 32) edges += Math.abs(frame[k]-frame[k-1])
      if (k >= 32) edges += Math.abs(frame[k]-frame[k-32])
    }
    contrast.push(Math.round(edges/(2*31*32)))
    for (let j = 0; j < i; j++) {
      let sum = 0
      for (let k = 0; k < frame.length; k++) sum += Math.abs(frame[k]-frames[j][k])
      differences.push(Math.round(sum/frame.length))
    }
  }
  return {contrast,differences}
}

export async function scorePhotos(tiles) {
  const canvas = document.createElement('canvas')
  canvas.width=canvas.height=32
  const ctx = canvas.getContext('2d',{willReadFrequently:true})
  ctx.imageSmoothingQuality='high'
  const frames=[]
  try {
    for (const tile of tiles) {
      const img=tile.querySelector('img')
      await img.decode()
      ctx.drawImage(img,0,0,32,32)
      const {data}=ctx.getImageData(0,0,32,32)
      const frame=new Uint8Array(1024)
      for(let k=0;k<frame.length;k++)frame[k]=Math.round(data[k*4]*.299+data[k*4+1]*.587+data[k*4+2]*.114)
      frames.push(frame)
    }
    return comparison(frames)
  } finally {
    canvas.width=0
    frames.forEach(frame=>frame.fill(0))
  }
}
