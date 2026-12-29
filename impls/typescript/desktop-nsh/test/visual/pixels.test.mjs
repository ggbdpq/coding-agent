import test from 'node:test'
import assert from 'node:assert/strict'
import { PNG, compare } from './pixels.mjs'

test('RGB 单通道差 24 不计，25 计入，全图和局部分开判定',()=>{
  const a=new PNG({width:100,height:80}), b=new PNG({width:100,height:80})
  a.data.fill(255)
  b.data.fill(255)
  for(let i=0;i<100;i++) b.data[i*4+2]=231
  for(let i=0;i<4;i++) b.data[i*4]=230
  const r=compare(a,b,{part:[0,0,10,10]})
  assert.equal(r.raw,4/8000)
  assert.equal(r.regions.part.raw,0.04)
  assert.equal(r.pass,false)
  assert.throws(()=>compare(a,new PNG({width:99,height:80}),{}),/尺寸/)
})
