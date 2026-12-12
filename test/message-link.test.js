import assert from 'node:assert/strict'
import test from 'node:test'
import {messageLink,composeMessage} from '../web/message-link.js'
import {command} from '../lib/linq/consumer.js'

const event='a'.repeat(48),secret='b'.repeat(48),joinSecret='c'.repeat(48),line='+12025550100'
const invite='https://example.com/event.html#'+new URLSearchParams({event,secret})
test('the shareable text link keeps the request in the fragment and preserves the international prefix',()=>{
  const u=new URL(messageLink(invite,line))
  assert.equal(u.search,'')
  assert.deepEqual(Object.fromEntries(new URLSearchParams(u.hash.slice(1))),{event,secret,sms:line})
  for(const value of [undefined,null,'','01234',line+'?body=hi'])assert.throws(()=>messageLink(invite,value))
})
test('Messages uses the verified line and a request-only JOIN on Apple and Android',()=>{
  for(const [userAgent,separator] of [['iPhone','&'],['Macintosh','&'],['Android','?']]){
    const {href,join}=composeMessage({line,event,secret,joinSecret,sms:'+12025550101'},{userAgent})
    assert.equal(href,'sms:'+line+separator+'body='+encodeURIComponent(join))
    assert.ok(!href.includes(secret))
    assert.deepEqual(command([{type:'text',value:join}]),{kind:'join',invitation:event+'.'+joinSecret})
    assert.equal(composeMessage({event,secret:joinSecret,line},{userAgent}).href,href)
  }
})
