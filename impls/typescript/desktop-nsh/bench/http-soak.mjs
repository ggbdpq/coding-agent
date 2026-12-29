// 实包常驻后端。每 25 轮在同一个空会话复测，再恢复工作会话并核对全部用户输入。
import { resolve, join } from "node:path";
import { closeSync, openSync, readFileSync, writeSync } from "node:fs";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { run } from "./http.mjs";
import { probe } from "./probe.mjs";

const [dir,backend,output,mode]=process.argv.slice(2);
if (!dir || !["ts","go"].includes(backend) || !output || mode && mode!=="--check")
  throw Error("node bench/http-soak.mjs <Tcode目录> ts|go <新文件.jsonl> [--check]");
const smoke=mode==="--check";
const rounds=smoke?4:500, periodMs=smoke?2000:14400, interval=smoke?2:25;
const hash=path=>createHash("sha256").update(readFileSync(path)).digest("hex");
const packageSha256=hash(resolve(dir,"../Tcode.zip"));
const runnerSha256=hash(backend==="ts"?process.execPath:join(dir,"nsh/assets/backend/gcode.exe"));
const fd=openSync(output,"wx");
const start=performance.now();
const elapsed=()=>performance.now()-start;
const write=(type,row)=>writeSync(fd,JSON.stringify({type,backend,smoke,ms:elapsed(),utc:new Date().toISOString(),...row})+"\n");
const check=(value,msg)=>{if (!value) throw Error(msg);};
const prompt=i=>"核对样例 "+String(i).padStart(3,"0");
let round=0, stage="init", timer, monitoring, probeError, completed=0;
const {ask,cores,close}=await probe();
write("start",{packageSha256,runnerSha256,cores,rounds,periodMs,interval,node:process.version});
async function observe(id) {
  await ask("own",{id});
  function sample() {
    if (monitoring || probeError) return;
    const from=elapsed();
    const frame={stage,round,from};
    monitoring=ask("sample",{children:true}).then(({rows,driverCpu})=>{
      write("sample",{...frame,rows,driverCpu});
    }).catch(e=>{probeError=e;}).finally(()=>{monitoring=null;});
  }
  timer=setInterval(sample,200);
  sample();
}

async function soak(client,exercise) {
  const reference=client.state.currentSessionId;
  await client.request("session/new",{});
  await client.wait(s=>s.currentSessionId!==reference,"new session");
  const work=client.state.currentSessionId;
  const t0=elapsed();
  async function select(id) {
    await client.request("session/select",{id});
    await client.wait(s=>s.currentSessionId===id && !s.busy,"select");
  }
  for (let i=1;i<=rounds;i++) {
    round=i;
    stage="running";
    if (probeError) throw probeError;
    const planned=t0+(i-1)*periodMs, sent=elapsed();
    const data=await exercise(prompt(i));
    check(data.messages===2*i && client.state.currentSessionId===work,"lost work");
    completed++;
    stage="idle";
    write("turn",{round,planned,sent,...data});
    await sleep(smoke?300:2000);
    write("idle",{round,...await ask("sample",{children:true})});
    if (i%interval===0) {
      stage="selecting";
      await select(reference);
      const s=client.state;
      check(!s.messages.length && !s.activity.length && !s.pending.length && !s.queued &&
        !s.usage.prompt_tokens && !s.usage.completion_tokens,"dirty reference session");
      stage="reference";
      await sleep(smoke?400:5000);
      write("reference",{round,messages:s.messages.length,sessions:s.sessions.length,...await ask("sample",{children:true})});
      stage="restoring";
      await select(work);
      const history=client.state.messages;
      check(history.length===i*2 && history.every((m,j)=>j%2 ? m.role==="assistant" && m.content==="首段😀中文完成" :
        m.role==="user" && m.content===prompt(j/2+1)),"history changed");
      stage="idle";
    }
    const target=planned+periodMs;
    if (elapsed()>target) write("overrun",{round,overrunMs:elapsed()-target});
    while (elapsed()<target) await sleep(Math.ceil(target-elapsed()));
  }
  check(elapsed()-t0>=rounds*periodMs && completed===rounds,"incomplete soak");
  write("duration",{completed,durationMs:elapsed()-t0});
  stage="exit";
}

try {
  const result=await run({dir,backend,scenario:"short",observe,soak});
  clearInterval(timer);
  await monitoring;
  if (probeError) throw probeError;
  const {rows,driverCpu}=await ask("end",{children:true});
  check(rows.length && rows.every(r=>r.dead),"unexpected active processes");
  write("end",{completed,exitCode:result.exitCode,metrics:result.metrics,rows,driverCpu});
  console.log(JSON.stringify({backend,smoke,completed,durationMs:elapsed(),exitCode:result.exitCode}));
} catch (e) {
  const error=e.message.replace(/https?:\/\/\S+/g,"[address]").replace(/[\w-]{24,}/g,"[id]");
  write("failed",{stage,round,completed,error});
  console.error(error);
  process.exitCode=1;
} finally {
  clearInterval(timer);
  await monitoring;
  await close();
  closeSync(fd);
}
