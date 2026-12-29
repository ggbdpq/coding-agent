// 只启动便携包内的实现。所有时间均在本驱动进程用 performance.now() 采集。
import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { readEvents, validRoot } from "../tcode.ts";

export const scenarios = ["empty","configured","history","short","resident","anthropic","long","tool","deny","queue",
  "cancel","reconnect","restore","retry","disconnect","truncated","slow","idle"];
const now = () => performance.now();
const check = (ok, msg) => { if (!ok) throw Error(msg); };

export function seed(backend, dataDir, project, endpoint, scenario) {
  check(["ts","go"].includes(backend), "unknown backend");
  mkdirSync(dataDir,{recursive:true});
  mkdirSync(project,{recursive:true});
  const apiKey = randomUUID();
  if (scenario !== "empty") {
    check(/^http:\/\/127\.0\.0\.1:\d+(?:\/v1)?\/?$/.test(endpoint), "model must be local");
    const config = {workspace:project,apiKey,model:"offline",baseUrl:endpoint,contextLimit:32000,
      protocol:scenario === "anthropic" ? "anthropic" : "openai"};
    writeFileSync(join(dataDir,"config.json"),JSON.stringify(config),{flag:"wx"});
  }
  if (scenario === "history") {
    const log = [{type:"meta",sessionId:"history",cwd:project,ts:1700000000000}];
    for (let i=1;i<=500;i++) {
      log.push({type:"message",message:{role:"user",content:"请核对第 "+i+" 条记录"}},
        {type:"message",message:{role:"assistant",content:"已核对第 "+i+" 条记录。"}});
    }
    mkdirSync(join(dataDir,"sessions"),{recursive:true});
    writeFileSync(join(dataDir,"sessions","history.jsonl"),log.map(x=>JSON.stringify(x)).join("\n")+"\n",{flag:"wx"});
  }
  return apiKey;
}

async function within(promise, label) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_,reject) => {
      timer = setTimeout(()=>reject(Error(label + " timeout")),15000);
    })]);
  } finally { clearTimeout(timer); }
}

async function launch(dir, backend, base, observe, metrics) {
  const bin = resolve(dir,"nsh/assets/backend");
  const env = {HOME:base,USERPROFILE:base,APPDATA:base,LOCALAPPDATA:base,TEMP:base,TMP:base,
    TCODE_DATA_DIR:join(base,"ts"),TCODE_KEYSTORE:"off",GCODE_DATA_DIR:join(base,"go"),GCODE_KEYSTORE:"off",
    GIT_CEILING_DIRECTORIES:base};
  for (const k of ["PATH","SystemRoot","ComSpec","PATHEXT"]) if (process.env[k]) env[k]=process.env[k];
  const ts = backend === "ts";
  const exe = ts ? process.execPath : join(bin,"gcode.exe");
  const args = ts ? [join(bin,"bin/tcode.js"),"web","--desktop"] : ["web","--desktop"];
  const start = now();
  const child = spawn(exe,args,{cwd:base,env,windowsHide:true});
  const closed = new Promise(resolve => child.once("close",code=>resolve(code)));
  let root, stream, reading, state, seq, received, failure;
  const events = [];
  const address = new Promise((resolve,reject) => {
    child.once("error",()=>reject(Error("spawn failed")));
    child.once("close",()=>reject(Error("exit before address")));
    createInterface({input:child.stdout}).on("line",line=>{
      if (validRoot(line)) { metrics.addressMs??=now()-start; resolve(line); }
    });
    child.stderr.resume();
  });
  async function request(path,body,status=200) {
    const response = await fetch(root+path,{redirect:"error",method:body?"POST":"GET",signal:AbortSignal.timeout(15000),
      headers:{"content-type":"application/json"},body:JSON.stringify(body)});
    check(response.status===status, path+" status "+response.status);
    return response.json();
  }
  async function wait(predicate,label) {
    await within((async()=>{
      for (;;) {
        if (failure) throw failure;
        if (predicate(state,events)) return;
        await new Promise(resolve=>{received=resolve;});
      }
    })(),label);
  }
  async function connect() {
    stream?.abort();
    await reading;
    const current = stream = new AbortController();
    let hello = false;
    const response = await within(fetch(root+"events",{redirect:"error",signal:current.signal}),"events");
    check(response.ok && response.headers.get("content-type")?.startsWith("text/event-stream"),"SSE response");
    reading = readEvents(response.body,e=>{
      const at = now();
      if (!hello) {
        check(e.type==="hello" && Number.isSafeInteger(e.state?.seq) && (!state || e.state.seq===seq),"invalid hello or missed events");
        hello = true;
        metrics.helloMs ??= at-start;
        state=e.state;
        seq=state.seq;
      } else {
        check(e.seq===++seq,"SSE sequence gap");
        if (e.type==="state") {
          check(e.state.seq===seq,"invalid state sequence");
          state=e.state;
        } else {
          check(e.sessionId===state.currentSessionId,"session mismatch");
          events.push({...e,at});
        }
      }
      if (!state.busy) client.idleAt=at;
      received?.();
    }).then(()=>{ if (!current.signal.aborted) failure=Error("unexpected SSE EOF"); },e=>{
      if (!current.signal.aborted) failure=e;
    }).finally(()=>received?.());
    await wait(()=>hello,"hello");
  }
  async function close() {
    stream?.abort();
    await reading;
    try {
      if (child.exitCode===null && root) {
        if ((await request("state")).busy) {
          await request("abort",{});
          await within((async()=>{while ((await request("state")).busy) await sleep(25);})(),"abort");
        }
        check((await request("command",{line:"/exit"})).exit,"/exit rejected");
      }
      const code=await within(closed,"exit");
      check(code===0,"nonzero exit "+code);
      if (failure) throw failure;
      return code;
    } catch (error) {
      // 故障清理绝不视为正常关窗。
      if (child.exitCode===null && child.pid) { child.kill(); await closed; }
      throw error;
    }
  }
  const client={pid:child.pid,connect,close,request,wait,events,get state(){return state;}};
  try {
    // 立即登记 PID，采样器异步初始化不挡地址、hello 或状态就绪的计时。
    const observing=child.pid && Promise.resolve(observe?.(child.pid)).catch(error=>error);
    root=await within(address,"address");
    await connect();
    check(typeof state.ready==="boolean" && !state.busy && !state.configError && !state.storageError,"invalid startup");
    metrics.readyMs=now()-start;
    const observed=await observing;
    if (observed instanceof Error) throw observed;
    return client;
  } catch (error) {
    await close().catch(()=>{});
    throw error;
  }
}

const short = ["首段😀","中文完成"];
const long = Array.from({length:64},(_,i)=>"第 "+(i+1)+" 段。\n"+("中文流式内容与代码示例。".repeat(8))+"\n```ts\nconst index = "+i+";\n```\n");
const file = "example.txt";
const usage = {prompt_tokens:11,completion_tokens:7};
const grep = {name:"grep",args:{pattern:"needle",path:file}};
const patch = {name:"apply_patch",args:{edits:[{file_path:file,old_string:"needle",new_string:"changed"}]}};
const shortAnswer = short.join("");

async function respond(req,res,job,key) {
  let body="";
  req.setEncoding("utf8");
  for await (const chunk of req) body+=chunk;
  const {scenario,model,t0,prompt} = job;
  const nth=model.length+1, anthropic=scenario==="anthropic";
  const elapsed=()=>now()-t0;
  const call={received:elapsed(),requestBytes:Buffer.byteLength(body),chunks:[],responseBytes:0,status:200};
  model.push(call);
  check(req.method==="POST" && req.url===(anthropic?"/v1/messages":"/v1/chat/completions"),"model path");
  check(anthropic?req.headers["x-api-key"]===key:req.headers.authorization==="Bearer "+key,"wrong backend key");
  const {messages,stream,model:name,tools}=JSON.parse(body);
  const last=messages.at(-1), user=messages.findLast(m=>m.role==="user")?.content;
  check(name==="offline" && stream && tools?.length,"invalid model request");
  const text=anthropic ? user[0]?.text : user;
  check(text===(scenario==="queue" && nth===2 ? "下一轮" : prompt),"wrong or replayed input");
  const actions=scenario==="tool" ? [grep,patch] : ["deny","truncated"].includes(scenario) ? [patch] : [];
  if (nth>1 && actions.length) {
    check(last.role==="tool" && last.tool_call_id==="call"+(nth-1),"tool response mismatch");
    if (actions[nth-2]===grep) check(last.content.includes("needle"),"grep missed fixture");
    if (scenario==="truncated") check(last.content.includes("truncated_args"),"truncation not handled");
  } else check(last.role==="user","unexpected model request");
  const digest=createHash("sha256");
  function send(chunk) {
    call.chunks.push(elapsed());
    call.responseBytes+=Buffer.byteLength(chunk);
    digest.update(chunk);
    res.write(chunk);
  }
  function done() {
    call.last=elapsed();
    call.sha256=digest.digest("hex");
    res.end();
  }
  if (scenario==="retry" && nth<=2) {
    call.status=nth===1 ? 429 : 503;
    res.writeHead(call.status);
    send("暂不可用");
    return done();
  }
  res.writeHead(200,{"Content-Type":"text/event-stream"});
  const data=value=>send("data: "+JSON.stringify(value)+"\n\n");
  const delta=(delta,finish_reason=null)=>data({choices:[{delta,finish_reason}]});
  const action=actions[nth-1];
  await sleep(scenario==="slow" ? 1000 : 8);
  if (action) {
    const raw=JSON.stringify(action.args);
    delta({tool_calls:[{id:"call"+nth,index:0,function:{name:action.name,arguments:raw.slice(0,5)}}]});
    await sleep(4);
    if (scenario==="truncated") delta({},"length");
    else delta({tool_calls:[{index:0,function:{arguments:raw.slice(5)}}]},"tool_calls");
  } else {
    if (anthropic) data({type:"message_start",message:{usage:{input_tokens:11,output_tokens:0}}});
    const content=scenario==="long" ? long : short;
    for (const [i,part] of content.entries()) {
      if (i) await sleep(scenario==="slow" ? 1000 : 4);
      if (anthropic) data({type:"content_block_delta",index:0,delta:{type:"text_delta",text:part}});
      else delta({content:part});
      if (i===0 && nth===1) {
        if (scenario==="cancel") {
          await once(res,"close");
          call.sha256=digest.digest("hex");
          call.cancelled=elapsed();
          job.cancel.resolve();
          return;
        }
        if (scenario==="disconnect") {
          await sleep(40);
          call.last=elapsed();
          call.sha256=digest.digest("hex");
          return res.destroy();
        }
        if (scenario==="reconnect" || scenario==="queue") await job.gate.promise;
      }
    }
  }
  if (anthropic) {
    data({type:"message_delta",usage:{output_tokens:7},delta:{stop_reason:"end_turn"}});
    data({type:"message_stop"});
  } else {
    data({choices:[],usage});
    send("data: [DONE]\n\n");
  }
  done();
}

function verify(job,client,project,data) {
  const {scenario,model,prompt}=job;
  const state=client.state, events=client.events;
  const stop=scenario==="cancel", broken=scenario==="disconnect", queued=scenario==="queue";
  const calls=({tool:3,deny:2,truncated:2,retry:3,queue:2})[scenario] ?? 1;
  check(!job.error && model.length===calls,job.error || "model request count");
  check(!state.storageError && !state.pending.length && !state.queued && !state.busy,"non-idle state");
  check(state.status===(stop?"aborted":broken?"error":"completed"),"unexpected turn status "+state.status);
  const expected=["turn_start","user"];
  if (scenario==="tool") expected.push("usage","tool_call","tool_result","usage","tool_call","permission","tool_result");
  if (scenario==="deny") expected.push("usage","tool_call","permission","tool_result");
  if (scenario==="truncated") expected.push("usage");
  const content=scenario==="long" ? long : stop || broken ? short.slice(0,1) : short;
  expected.push(...content.map(()=>"text"));
  if (stop) expected.push("command","aborted");
  else expected.push(broken?"error":"usage");
  expected.push("turn_end");
  if (queued) expected.push("turn_start","user","text","text","usage","turn_end");
  const names=events.map(e=>e.type);
  check(names.join()===expected.join(),"unexpected events "+names.join());
  const expectedText=content.join("")+(queued?shortAnswer:"");
  check(events.filter(e=>e.type==="text").map(e=>e.delta).join("")===expectedText,"SSE text mismatch");
  const usageCount=expected.filter(e=>e==="usage").length;
  for (const e of events) {
    if (e.type==="usage") check(e.prompt_tokens===11 && e.completion_tokens===7,"SSE usage mismatch");
    if (e.type==="turn_end") check(e.reason===state.status,"turn status mismatch");
  }
  for (const key of Object.keys(usage)) check(state.usage[key]===job.prior[key]+usage[key]*usageCount,"duplicate/missing usage");
  const expectedFile=scenario==="tool"?"changed":"needle";
  check(readFileSync(join(project,file),"utf8")===expectedFile+"\n","unexpected file effects");
  const messages=state.messages.slice(job.offset);
  check(messages[0]?.role==="user" && messages[0].content===prompt,"input replaced");
  check(messages.filter(m=>m.role==="user").length===(queued?2:1),"duplicate input");
  if (!stop && !broken) {
    check(messages.filter(m=>m.role==="assistant").map(m=>m.content).join("")===expectedText,"output mismatch");
  }
  const sessionDir=join(data,"sessions");
  const logs=readdirSync(sessionDir).filter(f=>f.endsWith(".jsonl")).sort().reverse();
  const persisted=logs.some(f=>{
    const log=readFileSync(join(sessionDir,f),"utf8");
    const rows=log.trimEnd().split("\n").map(line=>JSON.parse(line));
    if (rows[0].sessionId!==state.currentSessionId) return false;
    const saved=rows.filter(r=>r.type==="message").map(r=>r.message);
    return saved.length===state.messages.length && saved.every((m,i)=>m.role===state.messages[i].role &&
      (m.content??"")===(state.messages[i].content??"") && m.tool_call_id===state.messages[i].tool_call_id);
  });
  check(persisted,"message log mismatch");
  return {events:names,usage:state.usage,requests:calls,messages:state.messages.length,bytes:Buffer.byteLength(expectedText)};
}

async function turn(job,client,metrics,project,data,cpu) {
  const {scenario,model,prompt}=job;
  const {events,wait,request}=client;
  events.length=0;
  job.offset=client.state.messages.length;
  job.prior=client.state.usage;
  const before=await cpu?.();
  const t0=job.t0=now();
  check((await request("send",{text:prompt})).ok,"send rejected");
  metrics.acceptedMs=now()-t0;
  const ended=()=>events.at(-1)?.type==="turn_end";
  let pending, answered, stopped;
  if (scenario==="tool" || scenario==="deny") {
    await wait(()=>events.some(e=>e.type==="permission") || ended(),"approval");
    pending=events.find(e=>e.type==="permission");
    check(pending?.tool==="apply_patch" && pending.preview.includes(file),job.error || "invalid approval");
    answered=now();
    await request("permission",{id:pending.id,decision:scenario==="tool"?"allow":"deny"});
    metrics.approvalMs=now()-answered;
  }
  if (["cancel","queue","reconnect"].includes(scenario)) {
    await wait(()=>events.some(e=>e.type==="text") || ended(),"first delta");
    check(client.state.busy && !ended(),"expected in-progress output");
    if (scenario==="reconnect") {
      const start=now();
      await client.connect();
      check(client.state.busy && client.state.activity.at(-1)?.delta===short[0],"reconnection lost output");
      metrics.reconnectMs=now()-start;
      job.gate.resolve();
    } else {
      const entry={...client.state.queueOwner,id:"slot",text:"下一轮"};
      await request("queue",entry);
      await request("queue",entry);
      if (scenario==="cancel") {
        stopped=now();
        await request("abort",{});
      } else job.gate.resolve();
    }
  }
  await wait(s=>ended() && !s.busy,"final state");
  metrics.idleMs=client.idleAt-t0;
  if (cpu) {
    metrics.cpuMs=await cpu()-before;
    check(Number.isFinite(metrics.cpuMs) && metrics.cpuMs>=0,"CPU sample missing");
  }
  if (pending) {
    await request("permission",{id:pending.id,decision:"allow"},404);
    metrics.approvalResultMs=events.findLast(e=>e.type==="tool_result").at-answered;
  }
  if (stopped) {
    metrics.stopMs=client.idleAt-stopped;
    await within(job.cancel.promise,"model cancellation");
  }
  const evidence=verify(job,client,project,data);
  const sse=events.map(e=>e.at-t0);
  const text=events.filter(e=>e.type==="text").map(e=>e.at-t0);
  metrics.firstSseMs=text[0];
  metrics.lastSseMs=text.at(-1);
  metrics.modelReceiveMs=model[0].received;
  metrics.modelFirstMs=model[0].chunks[0];
  metrics.modelLastMs=model.at(-1).last ?? model.at(-1).chunks.at(-1);
  metrics.modelWaitMs=model.reduce((sum,c)=>sum+(c.last ?? c.chunks.at(-1))-c.received,0);
  metrics.localMs=metrics.idleMs-metrics.modelWaitMs;
  if (text.length>1) metrics.maxChunkGapMs=Math.max(...text.slice(1).map((at,i)=>at-text[i]));
  metrics.bytesPerSecond=1000*evidence.bytes/metrics.idleMs;
  return {...evidence,model,sse,metrics};
}

export async function run({dir,backend,scenario,observe,cpu,soak}) {
  check(["go","ts"].includes(backend),"unknown backend");
  check(scenarios.includes(scenario),"unknown scenario");
  const base=mkdtempSync(join(tmpdir(),"NSH HTTP "));
  const project=join(base,"样例"), data=join(base,backend), metrics={};
  let client, job, key;
  const server=createServer((req,res)=>{
    const active=job;
    if (!active) return res.writeHead(400).end();
    respond(req,res,active,key).catch(error=>{
      active.error=error.message;
      if (!res.headersSent) res.writeHead(400);
      res.end();
    });
  });
  const exercise=async (prompt,resultMetrics={},mode=scenario)=>{
    job={scenario:mode,prompt,model:[],gate:Promise.withResolvers(),cancel:Promise.withResolvers()};
    return await turn(job,client,resultMetrics,project,data,cpu);
  };
  let result;
  try {
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const endpoint="http://127.0.0.1:"+server.address().port+(scenario==="anthropic"?"":"/v1");
    key=seed(backend,data,project,endpoint,scenario);
    writeFileSync(join(project,file),"needle\n");
    client=await launch(dir,backend,base,observe,metrics);
    const {state}=client;
    check(state.ready===(scenario!=="empty") && state.config.workspace===(scenario==="empty"?"":project),"workspace/ready");
    const count=scenario==="history"?1000:0;
    check(state.messages.length===count,"history count");
    if (count) check(state.messages.every((m,i)=>m.role===(i%2?"assistant":"user") &&
      m.content===(i%2?"已核对第 "+((i+1)/2)+" 条记录。":"请核对第 "+(i/2+1)+" 条记录")),"history contents");
    result={metrics,messages:count,requests:0,events:[],usage:state.usage,bytes:0};
    if (soak) await soak(client,exercise);
    else if (scenario==="idle") {
      await sleep(60000);
      check(!(await client.request("state")).busy,"idle state");
    } else if (!["empty","configured","history"].includes(scenario)) {
      const first=scenario==="resident" && await exercise("首次请求");
      result=await exercise("核对样例",metrics);
      if (first) result.firstRequest=first;
      if (scenario==="disconnect") {
        const faultAt=job.t0+metrics.modelLastMs;
        result.recovery=await exercise("断流后新的输入",{},"short");
        metrics.recoveryMs=client.idleAt-faultAt;
      }
      if (scenario==="restore") {
        const snapshot=client.state;
        result.firstExit=await client.close();
        client=null;
        const next={};
        client=await launch(dir,backend,base,observe,next);
        check(client.state.currentSessionId===snapshot.currentSessionId && client.state.messages.length===2 &&
          client.state.messages[1].content===shortAnswer && client.state.usage.prompt_tokens===11 &&
          client.state.usage.completion_tokens===7 && job.model.length===1,"restore mismatch");
        metrics.restoreMs=next.readyMs;
      }
    }
    return result;
  } finally {
    job?.gate.resolve();
    try {
      const exitCode=await client?.close();
      if (result) result.exitCode=exitCode;
    } finally {
      server.close();
      server.closeAllConnections();
      rmSync(base,{recursive:true,force:true,maxRetries:5});
    }
  }
}
