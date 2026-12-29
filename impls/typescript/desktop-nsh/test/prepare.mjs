import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { createServer, request } from "node:http";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { validRoot } from "../tcode.ts";

for (const backend of ["TypeScript","Go"]) test(backend+" 切换准备拒绝在途请求和自动化，取消后恢复",async t=>{
  const home=mkdtempSync(join(tmpdir(),"NSH 空闲 "));
  const env={TCODE_KEYSTORE:"off",TCODE_DATA_DIR:join(home,"data"),GCODE_KEYSTORE:"off",
    GCODE_DATA_DIR:join(home,"go"),HOME:home,USERPROFILE:home};
  for(const k of ["PATH","TEMP","TMP","SystemRoot","ComSpec"]) env[k]=process.env[k];
  const go=backend==="Go";
  const exe=go?resolve(process.env.GCODE_EXE || ".nsh/gcode.exe"):process.execPath;
  const args=go?[]:[resolve("../bin/tcode.js")];
  const child=spawn(exe,[...args,"web","--desktop"],{cwd:home,windowsHide:true,env,stdio:["ignore","pipe","ignore"]});
  const exited=once(child,"exit");
  t.after(async()=>{child.kill();await exited;rmSync(home,{recursive:true,force:true,maxRetries:5})});
  const root=await new Promise((ok,fail)=>{
    const timer=setTimeout(()=>fail(Error("启动超时")),15000);
    createInterface({input:child.stdout}).on("line",s=>{if(validRoot(s)){clearTimeout(timer);ok(s)}});
  });
  const post=(path,body="{}")=>fetch(root+path,{method:"POST",body,redirect:"error",headers:{"Content-Type":"application/json"}});
  const slow=request(root+"sessions/search",{method:"POST",headers:{Expect:"100-continue","Content-Type":"application/json"}});
  slow.on("error",()=>{});
  slow.flushHeaders();
  await once(slow,"continue");
  const reserved=await post("runtime/prepare");
  const response=once(slow,"response");
  slow.end('{"query":"项目"}');
  (await response)[0].resume();
  assert.equal(reserved.status,409);
  assert.equal((await post("runtime/prepare","[]")).status,400);
  assert.deepEqual(await (await post("runtime/prepare")).json(),{ok:true});
  const query=()=>post("sessions/search",'{"query":"项目"}');
  assert.equal((await query()).status,409);
  assert.equal((await fetch(root+"state")).status,200);
  assert.deepEqual(await (await post("runtime/cancel")).json(),{ok:true});
  assert.equal((await query()).status,200);

  let calls=0, stream;
  const model=createServer((req,res)=>{
    req.resume();
    calls++;
    stream=res;
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    res.write('data: {"choices":[{"delta":{"content":"开始"}}]}\n\n');
  });
  t.after(()=>{model.closeAllConnections();model.close()});
  model.listen(0,"127.0.0.1");
  await once(model,"listening");
  const baseUrl="http://127.0.0.1:"+model.address().port+"/v1";
  assert.equal((await post("workspace",JSON.stringify({workspace:home}))).status,200);
  assert.equal((await post("config",JSON.stringify({baseUrl,model:"offline",apiKey:randomUUID(),protocol:"openai",contextLimit:4096}))).status,200);
  const task=JSON.stringify({name:"切换验证",prompt:"等待模型"});
  assert.equal((await post("automations",task)).status,200);
  for(let i=0;i<200 && !stream;i++) await delay(20);
  assert.equal(calls,1);
  assert.equal((await (await fetch(root+"state")).json()).busy,false);
  assert.equal((await post("runtime/prepare")).status,409);
  stream.end('data: [DONE]\n\n');
  let status;
  for(let i=0;i<200;i++){
    const {automations}=await (await fetch(root+"automations")).json();
    status=automations[0].status;
    if(status==="completed") break;
    await delay(20);
  }
  assert.equal(status,"completed");
  assert.equal((await post("runtime/prepare")).status,200);
  assert.equal((await post("automations",task)).status,409);
  assert.equal(calls,1);
});
