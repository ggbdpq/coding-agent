import { compare,bounds,cropBox,loadPNG,writePNG,zoom } from './pixels.mjs'
import { read,save,sha,matrix } from './scenes.mjs'
import { copyFileSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

// 对有底色或描边的控件检测边缘。文字、图标测量着墨范围，禁止用 DOM 位置替代实测。
function measure(img,s,areas){
  const result={}, {width:w,height:h}=img, {dark,state}=s, d=s.dpi/96
  const g=(x,y)=>img.data[(Math.round(y)*w+Math.round(x))*4+1]
  const ink=c=>dark?c>145:c<135
  const border=dark?66:220
  const pad=n=>Math.round(n*d)
  if(state==='settings'){
    result.modal=bounds(img,[0,0,w,h],c=>c>248)
    const m=result.modal
    if(m)result.settingLabel=bounds(img,[m[0]+pad(20),m[1]+pad(70),m[0]+pad(120),m[1]+pad(120)],ink)
    return result
  }
  if(areas.aside){
    const rail=bounds(img,[0,pad(57),pad(290),pad(62)],c=>dark?c<27:c<251)
    result.rail=rail && [0,0,rail[2],h]
    result.tree=bounds(img,areas['#trees'],c=>dark?c>80:c<204,pad(5))
  }
  const left=result.rail?.[2]||0
  if(state!=='new'){
    const line=bounds(img,[w-pad(90),pad(46),w-pad(10),pad(61)],c=>dark?c>=43:c<241)
    result.header=line && [left,0,w,line[3]]
  }
  result.engine=bounds(img,[areas['.engine'][0]-pad(20),0,areas['.engine'][2]+pad(5),pad(46)],(c,r,b)=>c>r+60&&c>b+16||r>c+70&&c>b+55)
  if(state==='new'){
    result.mascot=bounds(img,areas['.mascot'],(c,r,b)=>Math.abs(r-b)>25||ink(c),pad(8))
    result.title=bounds(img,areas.h1,ink,pad(4))
    result.send=bounds(img,areas['#sendBtn'],c=>dark?c>46:c<240,pad(4))
    result.quick=bounds(img,areas['.quick'],c=>dark?c>43:c<240,pad(6))
  }
  if(state==='trace'){
    result.traceTitle=bounds(img,areas['.trail h2'],ink,pad(8))
    const [x,y,r,b]=areas['.event button']
    let button=null
    for(let j=y-pad(65);j<b+pad(145);j++){
      let count=0
      for(let i=x+pad(10);i<r-pad(10);i++) if(Math.abs(g(i,j)-border)<3)count++
      if(count>50*d){
        button=bounds(img,[x-pad(8),j,r+pad(12),j+pad(39)],c=>Math.abs(c-border)<3)
        break
      }
    }
    result.locate=button
  }
  // 扫描多处连续描边，不把空白中的最近位置当作边界。
  function card(box,type){
    const [x,y,r,b]=box
    function line(start,low,high,horizontal,limit){
      for(let n=0;n<=limit;n++) for(const side of [-1,1]){
        const coord=start+n*side
        let count=0
        for(let p=low;p<high;p++){
          const v=horizontal?g(p,coord):g(coord,p)
          if(Math.abs(v-border)<4||type==='composer'&&Math.abs(v-(dark?125:163))<5)count++
        }
        if(count>(high-low)*.65)return coord
      }
    }
    const t=line(y,x+pad(28),r-pad(28),true,pad(28))
    const bottom=line(b-1,x+pad(28),r-pad(28),true,pad(type==='patch'?85:25))
    if(t===undefined||bottom===undefined)return null
    const l=line(x,t+pad(20),bottom-pad(20),false,pad(14))
    const right=line(r-1,t+pad(20),bottom-pad(20),false,pad(14))
    return l===undefined||right===undefined?null:[l,t,right+1,bottom+1]
  }
  if(areas['.composer'])result.composer=card(areas['.composer'],'composer')
  if(areas['.patch'])result.patch=card(areas['.patch'],'patch')
  if(areas['.diff']){
    const [x,y,r,b]=areas['.diff']
    result.additions=bounds(img,[x,y-pad(16),r,b+pad(18)],(g,r,b)=>dark?
      Math.abs(r-28)<3&&Math.abs(g-55)<3&&Math.abs(b-43)<3:
      Math.abs(r-235)<3&&Math.abs(g-249)<3&&Math.abs(b-241)<3)
    // 背景对齐不能证明代码缩进正确。跳过行号与加号，单独测量新增代码的着墨边界。
    const green=result.additions
    result.addedCode=green && bounds(img,[green[0]+pad(53),green[1],green[2],green[3]],c=>dark?c>145:c<170)
  }
  if(areas['.decision .primary']){
    result.allow=bounds(img,areas['.decision .primary'],c=>dark?c>178:c<90,pad(5))
    result.deny=bounds(img,areas['.decision .border'],c=>dark?c>51:c<240,pad(5))
  }
  return result
}
export function inspect(base,out,spec){
  const stem=join(out,spec.key)
  copyFileSync(join(base,spec.key+'.png'),stem+'-html.png')
  const a=loadPNG(stem+'-html.png'),b=loadPNG(stem+'-nsh.png')
  const s=read(join(base,spec.key+'.json'))
  const scale=s.dpi/96
  assert.equal(Math.round(s.w*scale),a.width)
  assert.equal(Math.round(s.h*scale),a.height)
  const boxes=Object.fromEntries(s.areas.map(k=>[k,cropBox(s.elements[k].rect,scale)]))
  const {heat,pair,overlay,...metrics}=compare(a,b,boxes)
  const expected=measure(a,s,boxes),actual=measure(b,s,boxes)
  const rect=r=>r && [r[0],r[1],r[2]-r[0],r[3]-r[1]].map(v=>v/scale)
  const geometry={}
  for(const k of Object.keys(expected)){
    const html=rect(expected[k]),nsh=rect(actual[k])
    const delta=html&&nsh?nsh.map((v,i)=>v-html[i]):null
    const max=delta?Math.max(...delta.map(Math.abs),Math.abs(delta[0]+delta[2]),Math.abs(delta[1]+delta[3])):null
    geometry[k]={html,nsh,delta,max}
  }
  const failed=Object.keys(geometry).filter(k=>geometry[k].max===null||geometry[k].max>4)
  const result={key:s.key,hash:sha(stem+'-nsh.png'),...metrics,geometry,failed,pass:metrics.pass&&!failed.length}
  save(stem+'.json',result)
  writePNG(stem+'-pair.png',pair)
  writePNG(stem+'-overlay.png',overlay)
  writePNG(stem+'-heat.png',heat)
  for(const [i,k] of metrics.worst.entries())writePNG(stem+'-zoom'+(i+1)+'.png',zoom([a,b,heat],boxes[k]))
  return result
}
export function report(base,out){
  const results=[]
  const proof=read(join(out,'capture.json'))
  const pct=n=>(100*n).toFixed(2)+'%'
  const table=['| 场景 | 全图 | 局部前三 | 几何超差或未测 | 判定 |','|---|---:|---|---|---|']
  for(const spec of matrix()){
    const name=spec.key
    try{
      const record=proof.frames[name]
      assert.ok(record?.stable && record.hash===sha(join(out,name+'-nsh.png')),'未获得有效稳定帧')
      const result=inspect(base,out,spec)
      results.push(result)
      const worst=result.worst.map(k=>k+' '+pct(result.regions[k].raw)).join('、')
      const failed=result.failed.map(k=>k+' '+(result.geometry[k].max??'未测')).join('、')
      table.push('| ['+name+'](./'+name+'-pair.png) | '+pct(result.raw)+' | '+worst+' | '+failed+' | '+(result.pass?'通过':'未通过')+' |')
      console.log(name,pct(result.raw),worst,failed)
    }catch(err){
      console.error(name,err.message)
      table.push('| '+name+' | — | — | '+err.message+' | 未验证 |')
    }
  }
  writeFileSync(join(out,'report.md'),table.join('\n')+'\n')
  return results.length===matrix().length && results.every(r=>r.pass)
}
