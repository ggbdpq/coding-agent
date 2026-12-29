import { createRequire } from 'node:module'
import { readFileSync,writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'

// 使用项目现有 Playwright 随附的无损 PNG 编解码器。
const require=createRequire(import.meta.url)
export const {PNG}=createRequire(require.resolve('playwright'))('playwright-core/lib/utilsBundle')
export const loadPNG=file=>PNG.sync.read(readFileSync(file))
export const writePNG=(file,img)=>writeFileSync(file,PNG.sync.write(img,{deflateLevel:2}))
export const cropBox=([x,y,w,h],scale)=>[x,y,x+w,y+h].map(v=>Math.round(v*scale))
const get=(a,x,y,c=1)=>a.data[4*(y*a.width+x)+c]
export function bounds(a,rect,select,pad=0){
  const [x,y,r,b]=rect
  let l=a.width,t=a.height,right=-1,bottom=-1
  for(let j=Math.max(y-pad,0);j<Math.min(a.height,b+pad);j++){
    for(let i=Math.max(x-pad,0);i<Math.min(a.width,r+pad);i++){
      if(!select(get(a,i,j),get(a,i,j,0),get(a,i,j,2)))continue
      l=Math.min(l,i);t=Math.min(t,j);right=Math.max(right,i);bottom=Math.max(bottom,j)
    }
  }
  return right<0?null:[l,t,right+1,bottom+1]
}
export function compare(a,b,boxes){
  const {width:w,height:h}=a
  assert.ok(w===b.width && h===b.height,'客户区与原型物理尺寸不同')
  const heat=new PNG({width:w,height:h}),overlay=new PNG({width:w,height:h})
  const pair=new PNG({width:w*2,height:h})
  PNG.bitblt(a,pair,0,0,w,h,0,0)
  PNG.bitblt(b,pair,0,0,w,h,w,0)
  const diffs=new Uint8Array(w*h)
  // 统计两侧都有局部明暗变化的像素，辅助识别边缘差异。原始计数不扣除此项。
  function edge(data,k){
    const q=data[k+1]
    return Math.abs(q-data[k+5])>32||Math.abs(q-data[k-3])>32||
      Math.abs(q-data[k+4*w+1])>32||Math.abs(q-data[k-4*w+1])>32
  }
  for(let k=0;k<a.data.length;k+=4){
    let d=0
    for(let c=k;c<k+3;c++){
      overlay.data[c]=(a.data[c]+b.data[c]+1)>>1
      d=Math.max(d,Math.abs(a.data[c]-b.data[c]))
    }
    if(d>24)diffs[k/4]=edge(a.data,k)&&edge(b.data,k)?2:1
    heat.data[k]=d>24?255:18
    heat.data[k+1]=d>24?210-Math.min(d,210):18
    heat.data[k+2]=d>24?55:24
    heat.data[k+3]=overlay.data[k+3]=255
  }
  function stats([x,y,r,b]){
    assert.ok(x>=0&&y>=0&&r<=w&&b<=h&&r>x&&b>y,'区域越界 '+[x,y,r,b])
    let changed=0,bothEdges=0
    for(let j=y;j<b;j++)for(let i=x;i<r;i++){
      const d=diffs[j*w+i]
      if(d) changed++
      if(d===2) bothEdges++
    }
    const pixels=(r-x)*(b-y)
    return {pixels,changed,raw:changed/pixels,bothEdges}
  }
  const full=stats([0,0,w,h])
  const regions=Object.fromEntries(Object.entries(boxes).map(([k,box])=>[k,{box,...stats(box)}]))
  const worst=Object.keys(regions).sort((a,b)=>regions[b].raw-regions[a].raw).slice(0,3)
  return {...full,regions,worst,pass:full.raw<=.01 && worst.every(k=>regions[k].raw<=.03),heat,overlay,pair}
}

// 只在独立复核图中做最近邻放大，所有指标、并排、叠图及热图始终使用全尺寸原图。
export function zoom(images,[x,y,r,b]){
  const width=2*(r-x),height=2*(b-y)
  const out=new PNG({width,height:height*images.length})
  images.forEach((a,n)=>{
    for(let j=0;j<height;j++) for(let i=0;i<width;i++){
      const offset=4*((y+(j>>1))*a.width+x+(i>>1))
      out.data.writeUInt32LE(a.data.readUInt32LE(offset),4*((j+n*height)*width+i))
    }
  })
  return out
}
