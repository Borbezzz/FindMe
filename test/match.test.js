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
