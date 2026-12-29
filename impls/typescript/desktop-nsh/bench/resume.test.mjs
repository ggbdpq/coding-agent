import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checkpoint} from './resume.mjs'

test('更新中断后只重跑未收齐的批次，缺失资源、换包或改变计划均报错',()=>{
  const plan=[1,1,2,2].map((batch,i)=>({layer:'old',scenario:'idle',batch,backend:i%2?'ts':'go'}))
  const prev={mode:'full',plan,old:'a',fresh:'b'}
  const data=plan.slice(0,3).map((x,index)=>({...x,index,ok:true}))
  assert.equal(checkpoint(prev,prev,data,data),2)
  assert.equal(checkpoint(prev,prev,data.slice(0,2),data.slice(0,2)),2)
  assert.throws(()=>checkpoint(prev,prev,data,[]))
  assert.throws(()=>checkpoint(prev,{...prev,old:'x'},data,data))
  assert.throws(()=>checkpoint(prev,{...prev,plan:[]},data,data))
})
