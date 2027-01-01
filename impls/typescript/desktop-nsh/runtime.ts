export type Prompt = { id: string; tool: string; preview: string; scope?: string; once: boolean };
export type Model = { endpoint: string; name: string; protocol: string; limit: number };
export type Action =
  | { kind: "pick" | "new" | "stop" }
  | { kind: "command"; line: string }
  | { kind: "changes" }
  | { kind: "revert"; path: string }
  | { kind: "project"; path: string }
  | { kind: "model"; model: Model; key: string }
  | { kind: "profile"; id: string }
  | { kind: "yolo"; value: boolean }
  | { kind: "select"; id: string; workspace?: string }
  | { kind: "cancel"; id: string }
  | { kind: "rename"; id: string; title: string; workspace?: string }
  | { kind: "pin"; id: string; workspace: string; pinned: boolean }
  | { kind: "archive"; id: string; workspace: string; archived: boolean }
  | { kind: "answer"; id: string; choice: "allow" | "deny" | "always" | "scoped" }
  | { kind: "send" | "queue"; text: string };

export type Row = { role: "你" | "助手" | "工具" | "记录"; text: string; call?: string; output?: string; detail?: string; ms?: number };
export type Change = {path:string; diff?:string; revertable:boolean; deleted:boolean};
type SessionSummary = {id:string; title:string; mtime?:number; label?:string; pinned?:boolean; archived?:boolean};
export type State = {
  plan?: boolean;
  commands: {name:string; description:string}[];
  tools: string[];
  changes?: {files:Change[]; error?:string; truncated?:boolean};
  online: boolean; busy: boolean; ready: boolean; warning: string; status: string;
  project: string; projects: {path:string; name:string; available:boolean; sessions?:SessionSummary[]; sessionCount?:number}[];
  session: string; sessions: SessionSummary[]; title: string;
  model: Model; hasKey: boolean; input: number; output: number;
  profiles: {id:string; name:string; model:string; hasApiKey:boolean}[];
  profile?: string; yolo?: boolean;
  pending: Prompt[]; queued?: {id:string; text:string}; canQueue: boolean;
  rows: Row[];
  marks: {at:number; text:string; preview?:string; id?:string; tool?:string}[];
};
export interface RuntimeClient {
  act(action: Action): Promise<void>;
  reserve(step: "prepare" | "cancel"): Promise<void>;
  close(): void;
}
export const backends = ["TypeScript","Go","Python","Rust","C#"] as const;
export type Backend = typeof backends[number];
export type Launcher = (backend:Backend, publish:Publish, fail:(message:string)=>void)=>RuntimeClient;
export type Publish = (state: State) => void;
export function initial(): State {
  return { commands:[], tools:[], online:false, busy:false, ready:false, warning:"", status:"连接中",
    project:"", projects:[], session:"", sessions:[], title:"新会话", profiles:[],
    model:{endpoint:"", name:"", protocol:"auto", limit:100000}, hasKey:false,
    input:0, output:0, pending:[], canQueue:false, rows:[], marks:[] };
}

// 完整快照和流式事件共用同一套消息投影。构建快照时只修改新数组。
export function append(rows: Row[], row: Row) {
  const last = rows.at(-1);
  if (row.role === "助手" && last?.role === "助手") {
    rows[rows.length-1] = {...last, text:last.text + row.text};
  } else if (row.call && row.output != null) {
    const i = rows.findLastIndex(item => item.call === row.call && item.output == null);
    if (i >= 0) rows[i] = {...rows[i], output:row.output, ms:row.ms};
    else rows.push(row);
  } else rows.push(row);
}
