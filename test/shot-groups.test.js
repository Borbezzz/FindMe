import {test} from 'node:test'
import assert from 'node:assert/strict'
import {findGroups,groupShots,validScores} from '../lib/shot-groups.js'
import {comparison} from '../web/similarity.js'

const scores={contrast:[4,8,20],differences:[3,200,190]}
test('similarity sends only aggregate numbers and handles separate photos',()=>{
  const frames=[0,2,220].map(x=>new Uint8Array(1024).fill(x))
  assert.deepEqual(comparison(frames),{contrast:[0,0,0],differences:[2,220,218]})
  assert.deepEqual(groupShots(scores),[[1,0]])
  assert.deepEqual(groupShots({contrast:[10,5,1],differences:[7,14,7]}),[[0,1]])
  assert.equal(validScores(scores,3),true)
  for(const bad of [null,{}, {...scores,differences:[1]}, {...scores,contrast:[1,-2,3]}])
    assert.equal(validScores(bad,3),false)
})
test('sandbox input contains no gallery metadata, rejects malformed output and always closes',async()=>{
  const env={LUXOR_GROUPS_ENABLED:'true',LUXOR_API_KEY:'lx_fixture'}
  let closed=0,output=[[1,0]]
  const client=async()=>({async close(){},async create(config){
    assert.equal(config.allowOutbound,false)
    return {async waitReady(){},async close(){closed++},async run(args,options){
      assert.equal(options.withSecrets,false)
      assert.deepEqual(await new Response(options.stdin).json(),scores)
      return {exitCode:0,stdout:Buffer.from(JSON.stringify(output))}
    }}
  }})
  await assert.rejects(findGroups(scores,{},client))
  assert.deepEqual(await findGroups({...scores,secret:'private'},env,client),[[1,0]])
  for(output of [[[1,3]],[[0,0]],[[2]],[[0,1],[1,2]]])await assert.rejects(findGroups(scores,env,client))
  assert.equal(closed,5)
})
