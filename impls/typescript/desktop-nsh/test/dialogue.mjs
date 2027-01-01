// 由 unix.mjs / run.ps1 在临时构建目录调用。只连接用户已启动的本机模型。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [target,port,model,out]=process.argv.slice(2);
if (!["macos","linux","windows"].includes(target) || !/^[1-9]\d{0,4}$/.test(port) || +port>65535 || !model?.trim() || !out)
  throw Error("需要平台、本地端口、模型名称和截图目录");
const endpoint="http://127.0.0.1:"+port+"/v1";
const template=readFileSync(join(import.meta.dirname,"dialogue.template"),"utf8");
mkdirSync(out,{recursive:true});
const shots=mkdtempSync(join(out,"dialogue-"));
const env={...process.env,TCODE_KEYSTORE:"off",GCODE_KEYSTORE:"off"};
const root=mkdtempSync(join(process.cwd(),"dialogue-"));
for(const [backend,slug,key] of [
  ["TypeScript","typescript","TCODE"],["Go","go","GCODE"],["Python","python","PCODE"],
  ["Rust","rust","RCODE"],["C#","csharp","CCODE"]
]){
  const data=join(root,slug), workspace=join(data,"交接核对");
  mkdirSync(workspace,{recursive:true});
  env[key+"_DATA_DIR"]=data;
  const config=key==="TCODE"||key==="GCODE"
    ? {model,baseUrl:endpoint,apiKey:"local-only",contextLimit:16384,protocol:"openai"}
    : {model:{name:model,endpoint,limit:16384,protocol:"openai"}};
  writeFileSync(join(data,"config.json"),JSON.stringify({workspace,...config}));
  const code=String(randomInt(100000,1000000));
  const file=join(workspace,"handoff.txt");
  writeFileSync(file,"交接小组：青松\n交接编号："+code+"\n");
  let originalCall;
  for(const restore of [false,true]){
    // 首次宿主退出后移走源文件，第二次必须靠历史对话回答。
    if(restore) renameSync(file,join(data,"original.txt"));
    const fixture=JSON.stringify({backend,code,restore,slug});
    writeFileSync("Live.test.tsx",template.replace("__CASE__",fixture));
    execFileSync("nsh",["test","Live.test.tsx","--target",target,"--verbose"],{env,stdio:"inherit"});
    // 对照落盘记录，防止截图里出现了编号，实则没有调用工具或发生重复执行。
    const dir=join(data,"sessions");
    const histories=readdirSync(dir).filter(f=>f.endsWith(".jsonl")).map(f=>
      readFileSync(join(dir,f),"utf8").trim().split(/\r?\n/).map(line=>JSON.parse(line))
        .filter(r=>r.type==="message").map(r=>r.message));
    const messages=histories.find(list=>list.filter(m=>m.role==="user").length===(restore?3:2));
    assert.ok(messages,backend+" 未找到完整会话");
    const calls=messages.flatMap(m=>m.tool_calls??[]);
    const replies=messages.filter(m=>m.role==="tool");
    assert.equal(calls.length,1);
    assert.equal(calls[0].function.name,"read");
    assert.equal(JSON.parse(calls[0].function.arguments).file_path,"handoff.txt");
    assert.ok(calls[0].id);
    assert.equal(messages.filter(m=>m.role==="assistant")[0].content.trim(),"43");
    assert.equal(replies.length,1);
    assert.equal(replies[0].tool_call_id,calls[0].id);
    assert.ok(replies[0].content.includes("交接编号："+code));
    assert.equal(messages.at(-1).role,"assistant");
    assert.ok(messages.at(-1).content.includes(code));
    if(restore) assert.equal(calls[0].id,originalCall);
    else originalCall=calls[0].id;
    console.log(backend,restore?"重启后":"首次",code,"read",calls[0].id,"已匹配存档");
    for(const kind of restore?["reopened","restore"]:["chat","tool"]){
      const name=slug+"-"+kind+".png";
      copyFileSync(name,join(shots,name));
    }
  }
}
console.log("五个后端的会话和恢复截图："+shots);
