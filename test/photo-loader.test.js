import {test} from 'node:test'
import assert from 'node:assert/strict'
import {photoLoader} from '../web/album.js'

function fixture(t,read){
  let emit
  const watched=new Set(),urls=new Set()
  const original=globalThis.IntersectionObserver
  globalThis.IntersectionObserver=class {
    constructor(fn){emit=fn}
    observe(tile){watched.add(tile)}
    unobserve(tile){watched.delete(tile)}
    disconnect(){watched.clear()}
  }
  t.after(()=>{
    if(original)globalThis.IntersectionObserver=original
    else delete globalThis.IntersectionObserver
  })
  t.mock.method(URL,'createObjectURL',()=>{const url='blob:'+urls.size;urls.add(url);return url})
  t.mock.method(URL,'revokeObjectURL',url=>urls.delete(url))
  const loader=photoLoader(read)
  const tile={isConnected:true},image={}
  loader.watch('sample',tile,image,{host:false,browsing:true})
  const scroll=visible=>emit([{target:tile,isIntersecting:visible}])
  return {tile,image,loader,scroll,watched,urls}
}

test('a guest can leave the viewport during a read and return without fetching the photo again',async t=>{
  const file=new Blob(['sample'])
  const read=t.mock.fn(async()=>file)
  const {tile,image,loader,scroll,watched,urls}=fixture(t,read)
  assert.equal(read.mock.callCount(),0)
  scroll(true)
  scroll(false)
  assert.equal(await tile.load(),file)
  const src=image.src
  assert.ok(urls.has(src))
  assert.equal(watched.size,0)
  scroll(true)
  scroll(false)
  assert.equal(await tile.load(),file)
  assert.equal(read.mock.callCount(),1)
  assert.equal(image.src,src)
  assert.ok(urls.has(src))
  loader.clear()
  assert.equal(urls.size,0)
})

test('removing a photo during a read cannot recreate its preview',async t=>{
  const {loader,tile,image,urls}=fixture(t,async()=>new Blob(['sample']))
  const loading=tile.load()
  loader.remove(tile)
  await loading
  assert.equal(urls.size,0)
  assert.equal(image.src,undefined)
})

test('failed photo requests can retry and removal releases their object URL',async t=>{
  let calls=0
  const {loader,tile,image,urls}=fixture(t,async()=>{
    if(!calls++)throw Error('offline')
    return new Blob(['sample'])
  })
  await assert.rejects(tile.load(),/offline/)
  await tile.load()
  assert.ok(urls.has(image.src))
  loader.remove(tile)
  assert.equal(urls.size,0)
})
