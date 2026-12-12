const el=id=>document.getElementById(id)
el('guide').onclick=()=>el('instructions').showModal()
el('open').onclick=()=>el('join').showModal()
if(location.hash==='#join'){
  history.replaceState(null,'',location.pathname+location.search)
  el('join').showModal()
}
for(const close of document.querySelectorAll('.close'))close.onclick=()=>close.closest('dialog').close()
document.querySelector('#join form').onsubmit=e=>{
  e.preventDefault()
  const url=new URL(el('invite').value)
  const data=new URLSearchParams(url.hash.slice(1))
  if(url.origin!==location.origin||url.pathname!=='/event.html'||!['event','secret'].every(k=>/^[0-9a-f]{48}$/.test(data.get(k)))){
    el('join').querySelector('[role=status]').textContent='Use the full FindMe link, including the part after #.'
    return
  }
  const invite=new URLSearchParams({event:data.get('event'),secret:data.get('secret')})
  if(data.has('sms'))invite.set('sms',data.get('sms'))
  location.assign('/event.html#'+invite)
}
