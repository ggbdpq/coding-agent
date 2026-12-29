import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, copyFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, delimiter } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const dir = mkdtempSync(join(tmpdir(),"NSH 实测 "));
const data = join(dir,"data"), workspace = join(dir,"项目 A");
const dual = process.argv.includes("--dual"), errors = process.argv.includes("--errors");
const noNode = process.argv.includes("--no-node");
const timeout = process.argv.includes("--timeout");
const goData = join(dir,"go"), gcode = join(dir,"gcode.exe");
const key = randomUUID(), goKey = randomUUID();
const requests = [], owners = [];
const model = createServer(async(req,res)=>{
  let body = "";
  for await (const chunk of req) body += chunk;
  const {messages} = JSON.parse(body);
  const user = messages.findLast(m=>m.role==="user").content;
  requests.push(user);
  const owner = req.headers.authorization==="Bearer "+key?"TS":req.headers.authorization==="Bearer "+goKey?"Go":"unknown";
  owners.push(owner);
  res.writeHead(200,{"Content-Type":"text/event-stream"});
  const send = data=>res.write("data: "+JSON.stringify(data)+"\n\n");
  if(user==="写入" || user==="拒写"){
    const prefix=dual?owner:"";
    const file=prefix+(user==="写入"?"native.txt":"denied.txt");
    if(messages.at(-1).role==="user")
      send({choices:[{delta:{tool_calls:[{index:0,id:user,function:{name:"write",arguments:JSON.stringify({file_path:file,content:"原生审批"})}}]}}]});
    else send({choices:[{delta:{content:user==="写入"?"写入完成":"拒绝完成"}}]});
    return res.end("data: [DONE]\n\n");
  }
  send({choices:[{delta:{content:"首段😀"}}]});
  if(user==="等待停止") return;
  await delay(1800);
  send({choices:[{delta:{content:"完成"}}]});
  send({usage:{prompt_tokens:11,completion_tokens:7},choices:[]});
  res.end("data: [DONE]\n\n");
});
try {
  model.listen(0,"127.0.0.1");
  await once(model,"listening");
  mkdirSync(data);
  mkdirSync(goData);
  mkdirSync(workspace);
  const baseUrl = "http://127.0.0.1:"+model.address().port+"/v1";
  if(!noNode) {
    writeFileSync(join(data,"config.json"),JSON.stringify({workspace}));
    writeFileSync(join(goData,"config.json"),JSON.stringify({workspace}));
  }
  for(const file of readdirSync(".")) if(/\.(tsx?|json)$/.test(file)) copyFileSync(file,join(dir,file));
  copyFileSync("test/contract.ts",join(dir,"contract.ts"));
  if(dual || noNode || timeout) copyFileSync(process.env.GCODE_EXE || ".nsh/gcode.exe",gcode);
  let script=resolve("../bin/tcode.js");
  if(timeout) {
    // 仅隐藏本轮临时目录中的 Go 副本。首次启动故意不报告就绪，重试接回真实 CLI。
    const source=pathToFileURL(script).href;
    script=join(dir,"timeout.mjs");
    writeFileSync(script,`
      import { existsSync, renameSync, writeFileSync } from "node:fs";
      const exe=new URL("gcode.exe",import.meta.url);
      if(existsSync(exe)) {
        renameSync(exe,new URL("disabled.exe",import.meta.url));
        writeFileSync(new URL("timeout.pid",import.meta.url),String(process.pid));
        setInterval(()=>{},1000);
      } else await import(${JSON.stringify(source)});
    `);
  }
  const manifest=JSON.parse(readFileSync("nsh.json","utf8"));
  manifest.capabilities.process.execute.push(gcode);
  writeFileSync(join(dir,"nsh.json"),JSON.stringify(manifest));
  const template=timeout?"timeout":noNode?"no-node":dual?"dual":errors?"errors":"live";
  writeFileSync(join(dir,"Live.test.tsx"),readFileSync("test/"+template+".template","utf8")
    .replace("ENDPOINT",baseUrl).replace("TEST_KEY",key).replace("GO_KEY",goKey));
  const cli=process.env.PATH.split(delimiter).map(p=>join(p,"nsh.exe")).find(existsSync);
  assert.ok(cli,"请将 nsh.exe 加入 PATH");
  const path=noNode?join(process.env.SystemRoot,"System32"):process.env.PATH;
  assert.ok(!noNode || !existsSync(join(path,"node.exe")));
  const child = spawn(cli,["test","--target","windows","Live.test.tsx"],{cwd:dir,windowsHide:true,
    env:{...process.env,PATH:path,HOME:dir,USERPROFILE:dir,APPDATA:dir,LOCALAPPDATA:dir,
      GCODE_DATA_DIR:goData,GCODE_KEYSTORE:"off",GCODE_NSH_CLI:gcode,
      TCODE_DATA_DIR:data,TCODE_KEYSTORE:"off",TCODE_NSH_NODE:"node.exe",TCODE_NSH_CLI:script}});
  let log = "";
  child.stdout.on("data",d=>log+=d);
  child.stderr.on("data",d=>log+=d);
  const [code] = await once(child,"close");
  assert.ok(!log.includes(key) && !log.includes(goKey) && !/\/t\/[\w-]{16}\//.test(log),"测试输出包含敏感字段");
  console.log(log.slice(-2400));
  assert.equal(code,0);
  if(timeout) {
    const pid=Number(readFileSync(join(dir,"timeout.pid"),"utf8"));
    assert.throws(()=>process.kill(pid,0),{code:"ESRCH"});
  }
  if(errors || noNode || timeout) assert.deepEqual(requests,[]);
  else {
    const turn=["你好","写入","写入","拒写","拒写","等待停止"];
    assert.deepEqual(requests,dual?[...turn,...turn]:turn.slice(0,3));
    assert.deepEqual(owners,requests.map((_,i)=>i<turn.length?"TS":"Go"));
    for(const prefix of dual?["TS","Go"]:[""]){
      assert.equal(readFileSync(join(workspace,prefix+"native.txt"),"utf8"),"原生审批");
      assert.ok(!existsSync(join(workspace,prefix+"denied.txt")));
    }
    const saved = readdirSync(join(data,"sessions")).filter(f=>f.endsWith(".jsonl"));
    assert.ok(saved.some(f=>readFileSync(join(data,"sessions",f),"utf8").includes("首段😀完成")));
  }
} finally {
  model.close();
  model.closeAllConnections();
  rmSync(dir,{recursive:true,force:true,maxRetries:5});
}
