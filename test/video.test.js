import {test} from 'node:test'
import assert from 'node:assert/strict'
import {groupTimes,timeLabel} from '../web/video.js'
test('adjacent matching samples share a timestamp range',()=>{
  assert.deepEqual(groupTimes([]),[])
  assert.deepEqual(groupTimes([0,2,4,10,14,16]),[{start:0,end:4},{start:10,end:10},{start:14,end:16}])
  assert.equal(timeLabel(4),'0:04')
  assert.equal(timeLabel(60),'1:00')
})
