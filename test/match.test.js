import {test} from 'node:test'
import assert from 'node:assert/strict'
import {matches,cutoff} from '../web/match.js'
test('a photo needs at least one close face',()=>{
  assert.equal(matches([0,0],[[1,1],[.2,.3]]),true)
  assert.equal(matches([0,0],[[1,1],[.4,.4]]),false)
})
test('missing, invalid and borderline faces do not qualify',()=>{
  for(const photos of [[],[[0]],[[NaN,0]],[[0,cutoff]]])assert.equal(matches([0,0],photos),false)
})

import {rank,model} from '../web/descriptor.js'
const v=x=>[x,...Array(127).fill(.05)]
test('rank the closest face once per photo and disregard invalid candidates',()=>{
  const hits=rank({model,queries:[v(0)],assets:[
    {id:'boundary',faces:[v(.42)]},{id:'bad',faces:[v(NaN)]},
    {id:'A',faces:[v(.35),v(.8)]},{id:'B',faces:[v(.1)]},{id:'A',faces:[v(.2)]}
  ]})
  assert.deepEqual(hits,[{id:'B',distance:.1},{id:'A',distance:.2}])
})
test('photo distance must be below 0.42 even when the two selfies are farther apart',()=>{
  const assets=[.419,.42,.45].map(x=>({id:String(x),faces:[v(x)]}))
  assert.deepEqual(rank({model,queries:[v(0)],assets}),[{id:'0.419',distance:.419}])
  assert.deepEqual(rank({model,queries:[v(0),v(.46)],assets:[{id:'A',faces:[v(.23)]}]}),
    [{id:'A',distance:.23}])
})
test('two references must agree and score the same face',()=>{
  const assets=[{id:'group',faces:[v(-.4),v(.8)]},{id:'correct',faces:[v(.3)]}]
  assert.deepEqual(rank({model,queries:[v(0),v(.4)],assets}),[{id:'correct',distance:.2}])
  for(const queries of [[],[v(0),v(.7)],[v(0),v(0),v(0)],[[.2]],[v(Infinity)]]){
    assert.throws(()=>rank({model,queries,assets}))
  }
  assert.throws(()=>rank({model:'old',queries:[v(0)],assets}))
})
