import { chromium } from 'playwright'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import assert from 'node:assert/strict'

export const sha=file=>createHash('sha256').update(readFileSync(file)).digest('hex')
export const prototypeHash='641d7f8b94c679e21963f847e23d50386e2477130e49d2fc3887fbdbcbeb1e56'
export const save=(file,data)=>writeFileSync(file,JSON.stringify(data,null,2)+'\n')
export const read=file=>JSON.parse(readFileSync(file,'utf8'))
export const sizes=[[1366,900],[1102,812],[800,720]]
export const key=(w,h,state,dark=false)=>w+'x'+h+'-'+state+(dark?'-dark':'')
export const scenes={
  new:{action:'新建会话，焦点在空输入框',expected:'h1',areas:'.mascot|h1|.composer|.toolbar|#sendBtn|.quick|.continue'},
  pending:{action:'继续同题任务，确认写入尚未发生',expected:'.decision .primary',areas:'.question>div|.steps|.answer|.patch|.diff|.decision|.decision .primary|.decision .border|.composer|.toolbar'},
  folded:{action:'折叠代码，保留审批操作',expected:'.patch details:not([open])',areas:'.patch|.decision|.decision .primary|.decision .border|.composer'},
  trace:{action:'切换轨迹，定位原差异',expected:'.event button',areas:'.trail h2|.history|.event button|.float-return button'},
  settings:{action:'打开设置并关闭',expected:'dialog[open]',areas:'dialog[open]|.setting'},
  allow:{action:'仅允许一次，核对临时文件',expected:'.decision .good',areas:'.patch|.diff|.decision|.reply-actions|.composer'},
  deny:{action:'拒绝，核对文件未改动',expected:'.decision .dim',areas:'.patch|.diff|.decision|.reply-actions|.composer'}
}
export function matrix(){
  const rows=[]
  for(const [w,h] of sizes) for(const [state,s] of Object.entries(scenes)) {
    const multi=state==='new'||state==='pending'
    if(!multi && w!==1366) continue
    for(const dark of multi?[false,true]:[false]){
      const areas=['header','.engine',...(w>840?['aside','#trees']:[]),...s.areas.split('|')]
      rows.push({key:key(w,h,state,dark),w,h,state,dark,...s,areas})
    }
  }
  return rows
}

// 首轮只读取 HTML，后续轮次根据哈希复用。无障碍状态与样式均保存，绝不从实窗回写。
export async function reference(file,base,dpi){
  assert.equal(sha(file),prototypeHash,'原型 SHA-256 不符')
  const rows=matrix(), lock=join(base,'lock.json')
  if(existsSync(lock)){
    const hashes=read(lock)
    for(const r of rows) for(const ext of ['.png','.json']){
      const name=r.key+ext
      assert.equal(sha(join(base,name)),hashes[name],'已锁定的原型证据发生变化 '+name)
    }
    return
  }
  mkdirSync(base,{recursive:true})
  const hashes={}
  const browser=await chromium.launch({executablePath:chromium.executablePath()})
  try {
    for(const [width,height] of sizes){
      const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:dpi/96,reducedMotion:'reduce',locale:'zh-CN',timezoneId:'Asia/Shanghai'})
      page.setDefaultTimeout(4000)
      await page.route(/^https?:/,r=>r.abort())
      await page.clock.setFixedTime(new Date('2026-12-29T04:00:00Z'))
      await page.addInitScript(()=>{let seed=27;Math.random=()=>((seed=seed*16807%2147483647)/2147483647)})
      const open=async()=>{
        await page.goto(pathToFileURL(file).href)
        await page.evaluate(()=>document.fonts.ready)
        await page.keyboard.press('Control+j')
      }
      const click=selector=>page.locator(selector).click()
      const theme=()=>click('.theme-button')
      async function snap(state,dark=false){
        const name=key(width,height,state,dark)
        const spec=rows.find(r=>r.key===name)
        await page.locator(spec.expected).first().waitFor()
        assert.equal(await page.locator('.engine:visible').count(),1)
        assert.equal(await page.locator('html.dark').count(),Number(dark))
        await page.mouse.move(1,1)
        await page.waitForTimeout(260)
        const meta=await page.evaluate(selectors=>{
          const result={}
          for(const s of selectors){
            const el=document.querySelector(s)
            if(!el) continue
            const {x,y,width,height}=el.getBoundingClientRect()
            if(!width || !height) continue
            const c=getComputedStyle(el),range=document.createRange()
            range.selectNodeContents(el)
            const lines=[...new Set([...range.getClientRects()].map(r=>Math.round(r.top)))]
            result[s]={rect:[x,y,width,height],font:c.font,lineHeight:c.lineHeight,color:c.color,background:c.backgroundColor,
              padding:c.padding,shadow:c.boxShadow,radius:c.borderRadius,scroll:[el.scrollLeft,el.scrollTop,el.scrollWidth,el.scrollHeight],lines}
          }
          return {elements:result,focus:document.activeElement.id||document.activeElement.tagName}
        },[...new Set([...spec.areas,'.title','.tabs','.tabs button:last-child','.theme-button','.nav button','#draft','.patch summary','.patch details[open] .diff','.thread','.project','.brand','.folderrow','.navfoot button:last-child','#stream','footer','dialog[open] button'])])
        for(const a of spec.areas) assert.ok(meta.elements[a],name+' 缺少 '+a)
        const capture=()=>page.screenshot({animations:'disabled',caret:'hide',type:'png'})
        let a=await capture(),stable=false
        for(let i=0;i<10;i++){
          await page.waitForTimeout(90)
          const b=await capture()
          if(a.equals(b)){stable=true;break}
          a=b
        }
        assert.ok(stable,'原型不稳定 '+name)
        writeFileSync(join(base,name+'.png'),a)
        save(join(base,name+'.json'),{...spec,...meta,dpi,version:browser.version()})
        for(const ext of ['.png','.json'])hashes[name+ext]=sha(join(base,name+ext))
        console.log('HTML',name)
      }
      await open()
      await snap('new')
      await theme()
      await page.locator('#draft').focus()
      await snap('new',true)
      await theme()
      await click('.continue')
      await snap('pending')
      await theme()
      await snap('pending',true)
      if(width===1366){
        await theme()
        await click('.patch summary')
        await snap('folded')
        await click('.patch summary')
        await page.locator('.diff').waitFor()
        await click('.tabs button:last-child')
        await snap('trace')
        await click('.event button')
        await page.locator('.decision .primary').waitFor()
        await page.keyboard.press('Control+,')
        await snap('settings')
        await page.keyboard.press('Escape')
        for(const decision of ['allow','deny']){
          if(decision==='deny'){await open(); await click('.continue')}
          await click('.decision '+(decision==='allow'?'.primary':'.border'))
          await page.locator('#toast').waitFor({state:'hidden'})
          await snap(decision)
        }
      }
      await page.close()
    }
    assert.equal(sha(file),prototypeHash)
    save(lock,hashes)
  } finally {await browser.close()}
}
