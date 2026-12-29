import test from 'node:test'
import assert from 'node:assert/strict'
import {decide, compare, order, gates} from './decision.mjs'

const pair=(value,n=100)=>({value,hi:-1,n,failTS:0,failGo:0})
const batch=()=>Object.fromEntries(gates.map(([name])=>[name,pair(-15)]))
test('两个批次须命中相同两项，15% 和 5% 包含边界，区间上界必须严格为负',()=>{
  const a=batch(), b=batch()
  assert.equal(decide([a,b],true),'go')
  a.start=pair(5); b.memory=pair(0)
  assert.equal(decide([a,b],true),'ts')
  b.memory=pair(-15); b.memory.hi=0
  assert.equal(decide([a,b],true),'ts')
  b.memory.hi=-1
  assert.equal(decide([a,b],true),'go')
  b.start=pair(5.01)
  assert.equal(decide([a,b],true),'ts')
})
test('缺样本、失败升高、功能未过及非有限数都不切换',()=>{
  const b=batch()
  for (const bad of [null,pair(NaN),pair(-40,99),{...pair(-50),failGo:1}])
    assert.equal(decide([batch(),{...b,first:bad}],true),'ts')
  assert.equal(decide([b],true),'ts')
  assert.equal(decide([b,b]),'ts')
})
test('配对重采样、零基线与均衡种子',()=>{
  assert.deepEqual(order(100,11),order(100,11))
  assert.equal(order(100,11).filter(x=>x[0]==='go').length,50)
  assert.equal(compare([[0,4],[0,3]],.5).value,null)
  const c=compare([[100,81],[100,81]],.95)
  assert.deepEqual([c.value,c.lo,c.hi,c.diff],[-19,-19,-19,-19])
})