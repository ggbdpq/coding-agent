import {test} from "node:test";
import assert from "node:assert/strict";
import {reduce} from "../tcode.ts";
import {initial} from "../runtime.ts";

test("轨迹按收到的顺序记录轮次、授权和用量，不给文本历史重复添加行",()=>{
  let s=initial();
  for(const packet of [
    {type:"turn_start"},
    {type:"user",text:"测试"},
    {type:"tool_call",name:"edit",call_id:"1"},
    {type:"permission",tool:"edit",id:"p",preview:"编辑"},
    {type:"tool_result",name:"edit",call_id:"1",output:"已修改"},
    {type:"usage",prompt_tokens:3,completion_tokens:2},
    {type:"turn_end",reason:"completed"},
  ]) s=reduce(s,{sessionId:s.session,...packet});
  assert.equal(s.rows.length,2);
  assert.deepEqual(s.marks.map(m=>[m.at,m.text]),[
    [0,"开始执行"],[2,"请求审批 · edit"],[2,"输入 3 · 输出 2"],[2,"已完成"],
  ]);
});

test("轨迹投影只取工具参数摘要、结果与真实耗时，重复调用 ID 不污染上条",()=>{
  let s=initial();
  const apply=(type,data)=>s=reduce(s,{sessionId:s.session,type,name:"bash",call_id:"x",...data});
  const address="http://127.0.0.1:3000/t/"+"x".repeat(16)+"/";
  apply("tool_call",{args:{command:"git status",secret:"不可展示"}});
  apply("tool_result",{ms:12,output:"内容"});
  apply("tool_call",{args:{command:"echo "+address}});
  apply("tool_result",{ms:0,output:"完成"});
  assert.equal(s.rows[0].detail,"git status");
  assert.equal(s.rows[0].ms,12);
  assert.equal(s.rows[1].ms,0);
  assert.ok(!JSON.stringify(s.rows).includes("不可展示"));
  assert.ok(!JSON.stringify(s.rows).includes(address));
});

test("已收到终态时撤下旧审批，轨迹保留预览但不能再点击授权",()=>{
  let s=initial();
  for (const packet of [
    {type:"turn_start"},{type:"tool_call",name:"edit",call_id:"a"},
    {type:"permission",tool:"edit",id:"1",preview:"编辑 demo.ts\n-a\n+b"},
    {type:"turn_end",reason:"aborted"},
  ]) s=reduce(s,{sessionId:s.session,...packet});
  assert.equal(s.pending.length,0);
  assert.equal(s.marks[1].preview,"编辑 demo.ts\n-a\n+b");
});
