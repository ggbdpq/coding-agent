// 补测输入与滚动。PrintWindow 采样只能给出可见变化间隔，不估算 GPU 实际丢帧。
import {spawnSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync,appendFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {seed} from './http.mjs'
import {quantile} from './decision.mjs'

const dest=resolve(process.argv[2])
mkdirSync(dest)
const file=join(dest,'interaction.jsonl')
for(const ui of ['old','new'])for(const backend of ['ts','go']){
  const d=mkdtempSync(join(tmpdir(),'nsh-scroll-'))
  const project=join(d,'示例项目')
  const config=join(d,backend,'config.json')
  seed(backend,join(d,backend),project,'http://127.0.0.1:1/v1','history')
  mkdirSync(join(d,'dev.tcode.workbench'))
  writeFileSync(join(d,'dev.tcode.workbench/storage.json'),JSON.stringify({backend:backend==='ts'?'TypeScript':'Go'}))
  const r=spawnSync('pwsh',['-NoProfile','-File',join(import.meta.dirname,'interaction.ps1'),ui,backend],{
    windowsHide:true,stdio:['ignore','pipe','pipe'],encoding:'utf8',cwd:project,
    env:{...process.env,HOME:d,USERPROFILE:d,LOCALAPPDATA:d,APPDATA:d,
      TCODE_DATA_DIR:join(d,'ts'),GCODE_DATA_DIR:join(d,'go'),TCODE_KEYSTORE:'off',GCODE_KEYSTORE:'off'}})
  if(r.status!==0){
    appendFileSync(file,JSON.stringify({ui,backend,exit:r.status,ok:false})+'\n')
    throw Error(r.stderr.slice(-800))
  }
  const item=JSON.parse(r.stdout)
  const preserved=JSON.parse(readFileSync(config)).workspace===project
  const summary={}
  for(const field of ['input','scroll']){
    const a=item[field]
    summary[field]={n:a.length,p50:quantile(a,.5),p95:quantile(a,.95),max:Math.max(...a),over50:a.filter(v=>v>50).length}
  }
  const ok=preserved&&item.cancelled&&item.exit===0&&item.orphans===0&&item.input.length===18&&item.scroll.length===60
  appendFileSync(file,JSON.stringify({ui,backend,...item,preserved,summary,ok})+'\n')
  console.log({ui,backend,ok,summary})
  if(ok)rmSync(d,{recursive:true,force:true})
  else process.exitCode=1
}
