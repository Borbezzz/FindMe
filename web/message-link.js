// Copy an HTTPS link so the recipient's device chooses the Messages URL format.
// Never let the URL supply the destination. Only use the server's current line.
export function messageLink(invitation,line){
  if(!/^\+[1-9]\d{6,14}$/.test(line))throw new Error('Texting unavailable for this event.')
  const url=new URL(invitation)
  const params=new URLSearchParams(url.hash.slice(1))
  params.set('sms',line)
  url.hash=params.toString()
  return url.href
}

export function composeMessage({line,secret,event,joinSecret},device){
  if(!/^\+[1-9]\d{6,14}$/.test(line)||![event,joinSecret||secret].every(x=>/^[0-9a-f]{48}$/.test(x)))
    throw new Error('Ask the organiser for a new text link.')
  const join='JOIN '+event+'.'+(joinSecret||secret)
  const apple=/iPhone|iPad|iPod|Macintosh/.test(device.userAgent)||device.platform==='MacIntel'
  return {join,href:'sms:'+line+(apple?'&':'?')+'body='+encodeURIComponent(join)}
}
