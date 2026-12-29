import { mkdirSync, readFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
import { reference, read, save, sha, matrix, prototypeHash } from './scenes.mjs'
import { capture } from './windows.mjs'
import { report } from './compare.mjs'

const [file,dpiText,dir,index]=process.argv.slice(2)
const dpi=Number(dpiText)
const release=resolve('.nsh/studio-isolated')
const exe=join(release,'Tcode/Tcode.exe')
const build=sha(join(release,'Tcode/nsh/bundle.nshc'))
const archive=sha(join(release,'Tcode.zip'))
const base=resolve('.nsh/visual/expected-'+dpi),out=resolve(dir,'round-'+index)
mkdirSync(out)
const app=read(join(release,'Tcode/nsh/app.json'))
assert.equal(app.id,'dev.tcode.workbench.studio','只允许独立验收实例')
const map=read(join(release,'Tcode-windows.map'))
assert.ok(map.sources.includes('Workbench.tsx') && map.sources.includes('Conversation.tsx'))
map.sources.forEach((name,i)=>assert.ok(map.sourcesContent[i]===readFileSync(name,'utf8'),name+' 已变动，请用 -Build 重新构建'))
const version=(cmd,args)=>execFileSync(cmd,args,{encoding:'utf8',windowsHide:true}).trim()
const meta={app,exe,build,archive,dpi,prototype:resolve(file),hash:sha(file),seed:27,masks:[],
  git:version('git',['rev-parse','HEAD']),branch:version('git',['branch','--show-current']),
  changes:version('git',['status','--short','--untracked-files=all',':/']).split('\n'),
  node:process.version,nsh:version('nsh',['-V']),go:version('go',['version']),scenes:matrix()}
save(join(out,'run.json'),meta)
if(index==='2'){
  const first=read(resolve(dir,'round-1/run.json'))
  assert.ok(first.archive===archive && first.build===build,'两轮之间产物已变化')
}
await reference(file,base,dpi)
try{
  await capture({exe,dpi,out,base,build})
} catch(error) {
  console.error(error)
  process.exitCode=2
} finally {
  assert.equal(sha(file),prototypeHash,'原型被改动')
  assert.equal(sha(join(release,'Tcode.zip')),archive)
  if(!existsSync(join(out,'capture.json'))||!report(base,out))process.exitCode=process.exitCode||1
}
