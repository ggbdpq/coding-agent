import { append, initial, type Action, type Prompt, type Publish, type Row, type RuntimeClient, type State } from "./runtime.ts";

export function validRoot(line:string) {
  const m = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/t\/[A-Za-z0-9_-]{16}\/$/.exec(line);
  return !!m && Number(m[1]) <= 65535;
}

export async function readEvents(stream: ReadableStream<Uint8Array>, receive: (packet:unknown)=>void) {
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8", {fatal:true});
  let buffer = "";
  const data: string[] = [];
  try {
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      buffer += decoder.decode(value,{stream:true});
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      for (const raw of lines) {
        const line = raw.replace(/\r$/, "");
        if (!line && data.length) {
          const body = data.join("\n");
          data.length = 0;
          if (body) receive(JSON.parse(body));
        } else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /,""));
        else if (line === "data") data.push("");
      }
    }
  } finally {
    await reader.cancel().catch(()=>{});
  }
}

type Usage = {prompt_tokens:number; completion_tokens:number};
type Event = {
  type:string; seq:number; sessionId:string; state:Snapshot;
  text:string; delta:string; name:string; call_id:string; summary:string; output?:string;
  args?:Record<string,unknown>; ms?:number;
  id:string; tool:string; preview:string; once?:boolean; grantKey?:string; grantLabel?:string;
  reason:string; sessionUsage?:Usage;
} & Usage;
type Snapshot = {
  seq:number; ready:boolean; busy:boolean; currentSessionId:string; title:string; status:string;
  config:{workspace:string; model:string; baseUrl:string; contextLimit:number; protocol:string; hasApiKey:boolean};
  projects:State["projects"]; sessions:State["sessions"]; configError?:string; storageError?:string; archiveError?:boolean; pinError?:boolean;
  planMode?:boolean; capabilities?:{commands?:State["commands"]; tools?:{name:string}[]};
  yolo?:boolean; modelProfiles?:State["profiles"]; activeModelProfileId?:string;
  activity:Event[]; messages:{role:string; content:string; tool_call_id?:string}[];
  pending:Event[]; usage:Usage; queued?:State["queued"]; queueOwner?:{sessionId:string; turnId:string};
};

function prompt(e:Event): Prompt {
  if (!e.id || !e.tool || typeof e.preview !== "string") throw Error();
  return {id:e.id, tool:e.tool, preview:redact(e.preview), once:!!e.once,
    scope:!e.once && e.grantKey ? e.grantLabel || "本次会话允许同类操作" : undefined};
}

export function redact(text:string) {
  return text.replace(/http:\/\/127\.0\.0\.1:\d+\/t\/[\w-]{16}\//g,"[本地服务地址已隐藏]");
}

function appendRow(rows:Row[], item:Row) {
  if (typeof item.text !== "string") throw Error();
  if (item.output != null) item.output=redact(item.output);
  append(rows,item);
  // 合并后再处理，避免认证地址跨 delta 拼回界面。
  const last = rows.at(-1)!;
  if (last.text.includes("/t/")) rows[rows.length-1]={...last,text:redact(last.text)};
}

function row(e:Event): Row | undefined {
  switch (e.type) {
    case "user": return {role:"你",text:e.text};
    case "text": case "text_delta": return {role:"助手",text:e.delta};
    case "tool_call": {
      // 只取与操作目标相关的字段，避免把整个工具实参（如文件内容）带到详情中。
      const arg = e.args?.command ?? e.args?.file_path ?? e.args?.pattern ?? e.args?.description;
      return {role:"工具",text:e.name,call:e.call_id,detail:typeof arg==="string"?redact(arg):undefined};
    }
    case "tool_result": return {role:"工具",text:e.name,call:e.call_id,output:e.output ?? e.summary,
      ms:typeof e.ms==="number" && e.ms>=0?e.ms:undefined};
    case "command": return {role:"记录", text:e.output || "命令无输出"};
    case "turn_end":
      if (e.reason === "aborted") return {role:"记录",text:"本轮已停止"};
      if (e.reason === "error") return {role:"记录",text:"本轮失败，请检查模型与网络设置"};
  }
}

// 轨迹只额外保存发生在对话行之间的事件，不再复制流式正文。
function marker(e:Event) {
  switch(e.type) {
    case "turn_start": return "开始执行";
    case "permission": return "请求审批 · "+redact(e.tool);
    case "usage": return "输入 "+e.prompt_tokens+" · 输出 "+e.completion_tokens;
    case "turn_end": if (e.reason==="completed") return "已完成"; break;
  }
}

function markAt(at:number,text:string,e:Event) {
  return e.type==="permission" ? {at,text,id:e.id,tool:e.tool,preview:redact(e.preview)} : {at,text};
}

function history(s:Snapshot) {
  const rows:Row[] = [];
  const marks:State["marks"] = [];
  if (s.activity?.length) {
    for (const event of s.activity) {
      const text=marker(event);
      if (text) marks.push(markAt(rows.length,text,event));
      const item = row(event);
      if (item) appendRow(rows,item);
    }
  } else {
    for (const m of s.messages) {
      if (m.role === "tool") appendRow(rows,{role:"工具",call:m.tool_call_id,text:"工具结果",output:m.content});
      else if (m.content && (m.role === "user" || m.role === "assistant"))
        appendRow(rows,{role:m.role === "user" ? "你" : "助手",text:m.content});
    }
  }
  return {rows,marks};
}

function status(value:string) {
  return ({running:"执行中",waiting_approval:"等待审批",aborted:"已停止",error:"执行失败",completed:"已完成"} as Record<string,string>)[value] || "就绪";
}

function snapshot(s:Snapshot): State {
  const c = s.config;
  if (!Number.isSafeInteger(s.seq) || s.seq < 0 || typeof s.busy !== "boolean" || typeof s.ready !== "boolean"
    || typeof c.workspace !== "string" || (s.currentSessionId !== null && typeof s.currentSessionId !== "string")
    || typeof s.title !== "string" || typeof s.status !== "string" || typeof c.model !== "string"
    || typeof c.baseUrl !== "string" || typeof c.protocol !== "string" || typeof c.hasApiKey !== "boolean"
    || !Number.isSafeInteger(c.contextLimit) || c.contextLimit <= 0
    || !Array.isArray(s.sessions) || !Array.isArray(s.projects) || !Array.isArray(s.pending)
    || !Number.isFinite(s.usage.prompt_tokens) || !Number.isFinite(s.usage.completion_tokens)) throw Error();
  return {
    online:true, busy:s.busy, ready:s.ready, session:s.currentSessionId, title:s.title, status:status(s.status),
    project:c.workspace, projects:s.projects, sessions:s.sessions, hasKey:c.hasApiKey,
    plan:typeof s.planMode==="boolean"?s.planMode:undefined,
    commands:s.capabilities?.commands ?? [], tools:s.capabilities?.tools?.map(t=>t.name) ?? [],
    yolo:typeof s.yolo==="boolean"?s.yolo:undefined, profile:s.activeModelProfileId,
    profiles:(s.modelProfiles??[]).map(({id,name,model,hasApiKey})=>({id,name,model,hasApiKey})),
    model:{endpoint:c.baseUrl, name:c.model, protocol:c.protocol, limit:c.contextLimit},
    input:s.usage.prompt_tokens, output:s.usage.completion_tokens, ...history(s),
    pending:s.pending.map(prompt), queued:s.queued, canQueue:!!(s.busy && s.queueOwner && !s.queued),
    warning:[s.storageError && "会话未保存，请检查数据目录权限和空间",
      s.pinError && "会话固定索引读取失败，已暂停固定与取消固定",
      s.archiveError && "会话归档索引读取失败，已暂停归档与恢复",s.configError && "配置异常，请检查模型设置和项目目录"].filter(Boolean).join(" · ")
  };
}

export function reduce(state:State, e:Event): State {
  if (e.type === "automation" || e.sessionId !== state.session) return state;
  const next = {...state};
  const mark=marker(e);
  if (mark) next.marks=[...state.marks,markAt(state.rows.length,mark,e)];
  if (e.type === "turn_start") { next.busy = true; next.status = "执行中"; }
  if (e.type === "permission" && !state.pending.some(p=>p.id === e.id))
    next.pending = [...state.pending,prompt(e)];
  if (e.type === "usage") {
    next.input += e.prompt_tokens;
    next.output += e.completion_tokens;
  }
  if (e.type === "tool_result" && e.sessionUsage) {
    next.input = e.sessionUsage.prompt_tokens;
    next.output = e.sessionUsage.completion_tokens;
  }
  if (e.type === "error" || e.type === "aborted") next.status = status(e.type);
  if (e.type === "turn_end") { next.status = status(e.reason); next.pending = []; }
  const item = row(e);
  if (item) {
    next.rows = state.rows.slice();
    appendRow(next.rows,item);
  }
  if (!Number.isFinite(next.input) || !Number.isFinite(next.output)) throw Error();
  return next;
}

export function connect(root:string, publish:Publish): RuntimeClient {
  if (!validRoot(root)) throw Error("后端地址无效");
  let state = initial(), seq = -1, generation = 0, delay = 300;
  // 仅记录本进程已确认的审批，避免下一份快照晚于 POST 回执时重复提交。
  const answered=new Set<string>();
  let owner: Snapshot["queueOwner"], writing = false, closed = false;
  let stream: AbortController, retry: ReturnType<typeof setTimeout> | undefined;
  let flush: ReturnType<typeof setTimeout> | undefined, text = "";
  const origin = root.split("/t/")[0];

  function flushText() {
    clearTimeout(flush);
    flush = undefined;
    if (text) {
      const rows = state.rows.slice();
      appendRow(rows,{role:"助手",text});
      state = {...state,rows};
      text = "";
    }
  }
  function emit() {
    flushText();
    publish(state);
  }
  function replace(s:Snapshot) {
    if (s.seq < seq) return;
    const next = snapshot(s);
    next.pending=next.pending.filter(p=>!answered.has(p.id));
    if (next.session===state.session && next.project===state.project && !next.busy) next.changes=state.changes;
    state = next;
    text = "";
    owner = s.queueOwner;
    seq = s.seq;
    emit();
  }
  function resync() {
    if (closed) return;
    generation++;
    stream.abort();
    state = {...state,online:false,status:"重新连接中"};
    emit();
    clearTimeout(retry);
    retry = setTimeout(listen,delay);
    delay = Math.min(delay*2,5000);
  }
  async function listen() {
    const current = ++generation;
    stream = new AbortController();
    const signal = stream.signal;
    let hello = false;
    const timer = setTimeout(()=>{if (current === generation && !hello) resync();},15000);
    try {
      const response = await fetch(root+"events",{redirect:"error",signal,headers:{Accept:"text/event-stream",Origin:origin}});
      if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) throw Error();
      await readEvents(response.body, value=>{
        if (current !== generation) return;
        const e = value as Event;
        if (!hello) {
          if (e.type !== "hello" || e.state.seq < seq) throw Error();
          replace(e.state);
          hello = true;
          clearTimeout(timer);
          return;
        }
        if (!Number.isSafeInteger(e.seq) || typeof e.type !== "string" || e.type === "hello") throw Error();
        if (e.seq <= seq) return;
        if (e.type === "state") {
          if (e.state.seq !== e.seq) throw Error();
          replace(e.state);
        } else {
          if (e.seq !== seq+1 || (e.type !== "automation" && !("sessionId" in e))) throw Error();
          if (e.type === "text" && e.sessionId === state.session) {
            if (typeof e.delta !== "string") throw Error();
            text += e.delta;
            flush ??= setTimeout(emit,32);
          } else {
            flushText();
            state = reduce(state,e);
            emit();
          }
          seq = e.seq;
        }
        delay = 300;
      });
    } catch { /* 连接错误可能携带认证路径，只显示连接状态。 */ }
    finally {
      clearTimeout(timer);
      if (current === generation) resync();
    }
  }

  async function act(a:Action) {
    if (closed || !state.online || writing) throw Error("连接不可用或请求正在处理中");
    const current = generation, session = state.session;
    const signal = stream.signal;
    const unknown = "结果未知，请同步后核对，勿重复提交";
    async function request(path:string, body?:object) {
      const r = await fetch(root+path,{method:body?"POST":"GET",redirect:"error",signal,
        headers:{"Content-Type":"application/json",Origin:origin},body:body?JSON.stringify(body):undefined});
      if (current !== generation) throw Error();
      if (!r.ok) throw r.status;
      const data = await r.json();
      if (current !== generation) throw Error();
      return data;
    }
    let route:string, body:object = {};
    switch (a.kind) {
      case "command": {
        const name=a.line.trim().split(/\s+/)[0].slice(1);
        if (state.busy || !a.line.startsWith("/") || !state.commands.some(c=>c.name===name))
          throw Error("当前后端不支持此命令或任务仍在执行");
        if (name==="yolo" || name==="approval") throw Error("请在输入框的权限菜单确认授权范围");
        if (state.plan && !["help","sessions","plan"].includes(name)) throw Error("只读规划中，请先退出只读模式");
        route="command"; body={line:a.line}; break;
      }
      case "changes": route="changes"; break;
      case "revert":
        if (state.plan || state.busy || !state.changes?.files.some(f=>f.path===a.path && f.revertable))
          throw Error("只读、运行中或没有可用的写前快照");
        route="changes/revert"; body={path:a.path}; break;
      case "pick": route="workspace/pick"; break;
      case "project": route="workspace"; body={workspace:a.path}; break;
      case "new": route="session/new"; break;
      case "rename": route="session/rename"; body={id:a.id,title:a.title,workspace:a.workspace}; break;
      case "pin": route="session/pin"; body={id:a.id,workspace:a.workspace,pinned:a.pinned}; break;
      case "archive": route="session/archive"; body={id:a.id,workspace:a.workspace,archived:a.archived}; break;
      case "select": route="session/select"; body={id:a.id,workspace:a.workspace}; break;
      case "profile":
        if (state.busy || !state.profiles.some(p=>p.id===a.id && p.hasApiKey)) throw Error("模型不可用");
        route="model-profiles/select"; body={id:a.id}; break;
      case "yolo":
        if (state.plan || state.busy || typeof state.yolo!=="boolean") throw Error("当前无法修改权限");
        route="yolo"; body={value:a.value}; break;
      case "model": {
        const {endpoint,name,protocol,limit} = a.model;
        if (!a.key.trim() && (!state.hasKey || endpoint !== state.model.endpoint)) throw Error("请重新输入密钥");
        if (!Number.isSafeInteger(limit) || limit<=0) throw Error("上下文上限须为正整数");
        route="config"; body={baseUrl:endpoint,model:name,protocol,contextLimit:limit,apiKey:a.key};
        break;
      }
      case "answer": {
        const p = state.pending.find(p=>p.id===a.id);
        if (!p || answered.has(a.id) || (state.plan && a.choice!=="deny") || (a.choice==="scoped" && !p.scope) || (a.choice==="always" && p.once)) throw Error("审批已失效或超出范围");
        route="permission"; body={id:a.id,decision:a.choice}; break;
      }
      case "send": route="send"; body={text:a.text}; break;
      case "stop": route="abort"; break;
      case "queue":
        if (!owner || !state.canQueue) throw Error("当前无法排队");
        route="queue"; body={id:Date.now().toString(36)+Math.random().toString(36).slice(2),text:a.text,
          sessionId:owner.sessionId,turnId:owner.turnId}; break;
      case "cancel": route="queue/cancel"; body={id:a.id}; break;
    }
    writing = true;
    const timeout = setTimeout(()=>{
      if (current===generation) resync();
    }, a.kind==="pick" ? 125000 : 15000);
    try {
      const result = await request(route,a.kind==="changes"?undefined:body) as {workspace?:string;ok?:boolean;changes?:State["changes"]};
      if (a.kind==="answer") answered.add(a.id);
      if (a.kind==="changes" || a.kind==="revert") {
        const changes=a.kind==="changes" ? result as State["changes"] : result.changes;
        if (state.session!==session || !Array.isArray(changes?.files) || (a.kind==="revert" && !result.ok)) throw Error();
        state={...state,changes};
        emit();
        return;
      }
      if (a.kind === "pick") {
        if (!result.workspace) return;
        if (session !== state.session) throw Error();
        await request("workspace",{workspace:result.workspace});
      }
      // POST 的内嵌快照生成于 sendState 之前，统一从新 GET 或 SSE 更新。
      const before = seq;
      const latest = await request("state") as Snapshot;
      if (current === generation && seq === before) replace(latest);
    } catch (error) {
      if (current === generation) resync();
      if (a.kind==="revert" && (error===409 || error===404)) throw Error("文件已变动或快照已失效，未撤销。请刷新变更。");
      if (error === 400) throw Error("参数无效，请检查输入和模型设置");
      if (error === 404 || error === 409) throw Error("状态已变化，请同步后核对");
      throw Error(unknown);
    } finally { clearTimeout(timeout); writing = false; }
  }
  let reservation:AbortController | undefined;
  async function reserve(step:"prepare"|"cancel") {
    if (closed || writing || reservation || (step==="prepare" && !state.online)) throw Error();
    const current = generation;
    const request = reservation = new AbortController();
    const timer = setTimeout(()=>request.abort(),5000);
    try {
      const response = await fetch(root+"runtime/"+step,{method:"POST",redirect:"error",signal:request.signal,
        headers:{"Content-Type":"application/json",Origin:origin},body:"{}"});
      if (!response.ok) throw response.status;
      if ((await response.json() as {ok?:boolean}).ok !== true) throw Error();
      if (step==="prepare" && current !== generation) throw Error();
    } finally { clearTimeout(timer); reservation = undefined; }
  }
  void listen();
  return {act,reserve,close(){
    closed = true;
    generation++;
    reservation?.abort();
    stream.abort();
    clearTimeout(flush);
    clearTimeout(retry);
  }};
}
