import process from "process";
import { initial, type Publish, type RuntimeClient, type State } from "./runtime.ts";
import { redact, reduce } from "./tcode.ts";

// 三种本地内核共用桌面协议。单个桌面客户独占匿名管道，不监听端口，不在参数中传密钥。
export function startPipe(backend:"Python"|"Rust"|"C#", publish:Publish, fail:(reason:string)=>void):RuntimeClient {
  const code={Python:"pcode",Rust:"rcode","C#":"ccode"}[backend];
  const python=process.env.PCODE_NSH_PYTHON ||
    (process.platform==="windows"?"asset:/backend/python/python3.13.exe":"asset:/backend/python/bin/python3.13");
  const entry=process.env.PCODE_NSH_CLI || "asset:/backend/pcode_nsh.py";
  const child=process.spawn(python,["-I","-B","-S","-X","utf8",entry,code],{stdin:"pipe",lines:true});
  let state=initial(), closed=false;
  // controller 串行派发动作。流式事件不消费请求回执。
  let pending:((error?:string)=>void) | undefined;
  function close() {
    if (closed) return;
    closed=true;
    pending?.(backend+" 后端已关闭");
    child.kill();
  }
  function failed() {
    if (closed) return;
    close();
    fail(state.online?backend+" 后端意外退出，未重发任务":"请检查 Python 3.13 运行时和 "+code+" 资源");
  }
  child.on("exit",failed);
  child.on("stderr",()=>{});
  child.on("stdout",line=>{
    if (closed) return;
    try {
      const packet=JSON.parse(line) as {
        results?:{call:string; output:string}[];
        hello?:string; state?:Partial<State>; event?:Parameters<typeof reduce>[1]; ok?:boolean; error?:string;
      };
      if (!state.online) {
        if (packet.hello!==code || !packet.state?.session || !Array.isArray(packet.state.tools)) throw Error();
        state={...state,online:true,status:"就绪"};
      }
      if (packet.state?.rows) {
        for (const row of packet.state.rows) {
          row.text=redact(row.text);
          if (row.output) row.output=redact(row.output);
          if (row.detail) row.detail=redact(row.detail);
        }
      }
      if (packet.state) state={...state,...packet.state};
      if (packet.results?.length) {
        // 回执从新到旧排列。调用 ID 可以跨轮复用，保留流式行的耗时、位置和展开状态。
        const rows=state.rows.slice();
        const start=rows.findLastIndex(row=>row.role==="你");
        const filled=new Set<number>();
        for (const result of packet.results) {
          const i=rows.findLastIndex((row,index)=>index>start && !filled.has(index) && row.call===result.call);
          if (i<0) continue;
          filled.add(i);
          if (rows[i].output!=="（用户已拒绝）")
            rows[i]={...rows[i],output:redact(result.output)};
        }
        state={...state,rows};
      }
      if (packet.event) state=reduce(state,{...packet.event,sessionId:state.session});
      if (packet.state || packet.event) publish(state);
      if (typeof packet.ok==="boolean") pending?.(packet.ok?undefined:packet.error || backend+" 操作失败");
    } catch { failed(); }
  });
  function request(action:object) {
    return new Promise<void>((resolve,reject)=>{
      if (closed || pending || !state.online) return reject(Error(backend+" 后端不可用"));
      const timer=setTimeout(failed,15000);
      pending=error=>{
        clearTimeout(timer);
        pending=undefined;
        if (error) reject(Error(error)); else resolve();
      };
      try { child.write(JSON.stringify(action)+"\n"); }
      catch { pending("无法发送 "+backend+" 请求，请检查输入长度"); }
    });
  }
  return {act:request,reserve:step=>request({kind:step}),close};
}
