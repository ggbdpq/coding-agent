import assert from 'node:assert/strict'

export function checkpoint(previous,current,rows,resources){
  assert.equal(current.mode,'full')
  for(const k of ['mode','seed','old','fresh','nodeHash','gates','plan'])
    assert.deepEqual(previous[k],current[k],k+' 变更，拒绝拼接')
  for(const [k,v] of Object.entries(previous.scripts??{}))
    if(k!=='run.mjs')assert.equal(current.scripts[k],v,k+' 变更')
  const plan=current.plan
  assert.ok(rows.length<plan.length && rows.length===resources.length)
  rows.forEach((r,i)=>{
    assert.ok(r.index===i && resources[i].index===i)
    for(const [k,v] of Object.entries(plan[i]))assert.equal(r[k],v)
  })
  const next=plan[rows.length]
  return plan.findIndex(r=>['layer','scenario','batch'].every(k=>r[k]===next[k]))
}
