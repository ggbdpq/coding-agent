import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { connect } from "../tcode.ts";

test("断流、序号缺口、旧连接、全局事件、审批边界和请求失败均不重复执行", async t=>{
  const prefix="/t/"+"x".repeat(16)+"/";
  const writes=[];
  let streams=0, redirected=0, sse, current, picker=null, code=200;
  const snap={seq:1,ready:true,busy:true,currentSessionId:"a",title:"测试",status:"running",
    config:{workspace:"here",model:"m",baseUrl:"https://example.org",protocol:"auto",contextLimit:4096,hasApiKey:true},projects:[],sessions:[],
    usage:{prompt_tokens:1,completion_tokens:2},messages:[{role:"user",content:"回退"}],
    activity:[{type:"user",text:"首条"}], pending:[{tool:"write",id:"1",once:true,grantKey:"x",preview:"测试"}]};
  const emit = e=>sse.write("data: "+JSON.stringify(e)+"\r\n\r\n");
  const server=createServer(async(req,res)=>{
    if(!req.url.startsWith(prefix)){redirected++;return res.writeHead(404).end()}
    const path=req.url.slice(prefix.length);
    if(path==="events"){
      streams++;
      sse=res;
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      emit({type:"hello",state:snap});
      return;
    }
    if(req.method==="POST"){
      let data="";
      for await (const chunk of req) data+=chunk;
      writes.push([path,JSON.parse(data)]);
      if(code===307) return res.writeHead(307,{Location:"/elsewhere"}).end();
      if(code===0) return res.destroy();
      res.writeHead(code,{"Content-Type":"application/json"});
      return res.end(JSON.stringify(path==="workspace/pick"?{workspace:picker}:{ok:true}));
    }
    res.end(JSON.stringify(snap));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const root="http://127.0.0.1:"+server.address().port+prefix;
  const client=connect(root,s=>current=s);
  t.after(()=>{client.close();server.closeAllConnections();server.close()});
  async function until(fn){
    for(let i=0;i<700;i++){
      if(fn()) return;
      await delay(10);
    }
    assert.fail(String(fn));
  }
  await until(()=>current?.online);
  assert.deepEqual(current.rows.map(r=>r.text),["首条"]);
  for(const choice of ["scoped","always"]) await assert.rejects(client.act({kind:"answer",choice,id:"1"}));
  assert.equal(writes.length,0);
  emit({type:"automation",seq:2});
  emit({type:"text",sessionId:"wrong",seq:3,delta:"过期"});
  emit({type:"text",sessionId:"a",seq:4,delta:"新"});
  emit({type:"text",sessionId:"a",seq:4,delta:"新"});
  emit({type:"usage",sessionId:"a",seq:5,prompt_tokens:2,completion_tokens:3});
  emit({type:"usage",sessionId:"a",seq:5,prompt_tokens:2,completion_tokens:3});
  emit({type:"turn_end",sessionId:"a",seq:6,reason:"completed"});
  emit({type:"state",seq:2,state:{...snap,seq:2}});
  await until(()=>current.status==="已完成");
  assert.equal(current.busy,true);
  assert.equal(current.input,3);
  assert.deepEqual(current.rows.map(r=>r.text),["首条","新"]);
  Object.assign(snap,{seq:8,busy:false,currentSessionId:"b",pending:[],activity:[]});
  emit({type:"text",sessionId:"a",seq:8,delta:"缺号"});
  await until(()=>!current.online);
  await assert.rejects(client.act({kind:"new"}));
  await until(()=>current.online && streams===2);
  assert.equal(current.session,"b");
  assert.equal(current.rows[0].text,"回退");
  sse.write("data: not-json\n\n");
  await until(()=>streams===3 && current.online);
  sse.destroy();
  await until(()=>streams===4 && current.online);
  await client.act({kind:"pick"});
  assert.deepEqual(writes,[["workspace/pick",{}]]);
  picker="项目二";
  await client.act({kind:"pick"});
  assert.deepEqual(writes.at(-1),["workspace",{workspace:picker}]);
  await client.act({kind:"select",id:"shared",workspace:"项目二"});
  assert.deepEqual(writes.at(-1),["session/select",{id:"shared",workspace:"项目二"}]);
  await client.act({kind:"select",id:"shared"});
  assert.deepEqual(writes.at(-1),["session/select",{id:"shared"}]);
  Object.assign(snap,{planMode:true,capabilities:{commands:[{name:"plan"},{name:"undo"}],tools:[{name:"read"}]}});
  emit({type:"state",seq:++snap.seq,state:snap});
  await until(()=>current.plan===true);
  const before=writes.length;
  await assert.rejects(client.act({kind:"command",line:"/undo"}));
  await assert.rejects(client.act({kind:"revert",path:"demo.ts"}));
  await assert.rejects(client.act({kind:"yolo",value:true}));
  assert.equal(writes.length,before);
  await client.act({kind:"command",line:"/plan"});
  assert.deepEqual(writes.at(-1),["command",{line:"/plan"}]);
  Object.assign(snap,{planMode:false,busy:true,pending:[{id:"p1",tool:"edit",preview:"demo.ts"}]});
  emit({type:"state",seq:++snap.seq,state:snap});
  await until(()=>current.pending.length===1);
  const answer={kind:"answer",id:"p1",choice:"allow"};
  await client.act(answer);
  await assert.rejects(client.act(answer));
  assert.equal(writes.filter(([path])=>path==="permission").length,1);
  Object.assign(snap,{busy:false,pending:[]});
  for (code of [400,404,409,307,0]){
    const n=writes.length;
    emit({type:"automation",seq:++snap.seq});
    await assert.rejects(client.act({kind:"send",text:"保留"}));
    await until(()=>current.online);
    assert.equal(writes.length,n+1);
  }
  assert.equal(redirected,0);
  emit({type:"text",sessionId:"b",seq:++snap.seq,delta:root});
  await until(()=>current.rows.length===2);
  assert.ok(!JSON.stringify(current).includes(root));
  client.close();
  await delay(400);
  assert.equal(streams,9);
});

test("不兼容的 hello 不得激活后端或记住偏好",async t=>{
  const bad={seq:0,busy:false,ready:false,currentSessionId:"a",config:{workspace:""},
    projects:[],sessions:[],usage:{prompt_tokens:0,completion_tokens:0},messages:[],pending:[]};
  const server=createServer((req,res)=>{
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    res.write("data: "+JSON.stringify({type:"hello",state:bad})+"\n\n");
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const root="http://127.0.0.1:"+server.address().port+"/t/"+"a".repeat(16)+"/";
  const updates=[];
  const client=connect(root,s=>updates.push(s.online));
  t.after(()=>{client.close();server.closeAllConnections();server.close()});
  for(let i=0;i<100 && !updates.length;i++) await delay(10);
  assert.deepEqual(updates,[false]);
});
