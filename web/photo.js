export async function convert(file){
  if(file.size>15*1024*1024||!['image/png','image/jpeg','image/webp'].includes(file.type))throw new Error('Choose JPG, PNG or WebP under 15 MB.')
  const image=await createImageBitmap(file)
  const ratio=Math.min(1,1800/Math.max(image.width,image.height))
  const canvas=document.createElement('canvas')
  canvas.width=image.width*ratio
  canvas.height=image.height*ratio
  canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height)
  image.close()
  const jpeg=canvas.toDataURL('image/jpeg',.87).split(',')[1]
  if(jpeg.length>4000000)throw new Error('Photo too large. Try a smaller file.')
  return jpeg
}
