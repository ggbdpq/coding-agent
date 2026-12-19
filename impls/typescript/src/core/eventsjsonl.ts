// 事件 JSONL 导出（specs/event.md「JSONL 导出」R10–R13）：壳层订阅侧的追加写消费者，
// 不改 turn 的唯一生产者地位。评测运行器（evals/）与审计经此采集事件流。
// 每行 = AgentEvent 原样展开 + 导出契约字段（ts/session_id/depth/parent_call_id），
// 导出字段固定排在展开之后——事件自身字段不可能覆盖导出契约字段。
import { appendFileSync, closeSync, openSync, readSync, statSync } from 'node:fs';
import type { AgentEvent } from '../kernel/types.ts';

/** 导出行类型：AgentEvent 加四个导出契约字段（字段名随 JSONL 线格式用 snake_case） */
export type ExportedAgentEvent = AgentEvent & {
  ts: string;
  session_id: string;
  /** 子智能体层级：主 Agent=0，task 派生=1（深度上限 1） */
  depth: number;
  /** 派生本子智能体的 task 调用 call_id；主 Agent 为 null */
  parent_call_id: string | null;
};

export interface EventsJsonlSession {
  id: string;
  depth?: number;
  parentCallId?: string | null;
}

/** 追加写 sink：每个事件恰一行、一行恰一个合法 JSON 对象；不截断已有内容 */
export function createEventsJsonlSink(
  filePath: string,
  session: EventsJsonlSession
): (ev: AgentEvent) => void {
  // 旧文件的最后一个对象可能没有行尾。只探测尾字节，不读入整份日志。
  let prefix = '';
  const stat = statSync(filePath, { throwIfNoEntry: false });
  if (stat?.isFile() && stat.size > 0) {
    const fd = openSync(filePath, 'r');
    try {
      const last = Buffer.alloc(1);
      if (readSync(fd, last, 0, 1, stat.size - 1) && last[0] !== 10) prefix = '\n';
    } finally { closeSync(fd); }
  }
  const depth = session.depth ?? 0;
  const parentCallId = session.parentCallId ?? null;
  return (ev: AgentEvent) => {
    const line: ExportedAgentEvent = {
      ...ev,
      ts: new Date().toISOString(),
      session_id: session.id,
      depth,
      parent_call_id: parentCallId,
    };
    appendFileSync(filePath, prefix + JSON.stringify(line) + '\n');
    prefix = '';
  };
}
