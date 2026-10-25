// 子智能体运行器（specs/subagent.md，ADR-005）：task 工具派生的深度 1 子循环。
// 组装面与父一致：runTurn + 固定中间件管线（planMode → 用户中间件 → permission），
// 不 import agentloop 内部状态；接线（注册 task、TCODE_SUBAGENT 开关生效）由
// 主线程第 4 阶段完成（docs/integration-requests/B.md）。
// 权限只降不升（§3）：有效工具集 = 声明集 ∩ 父当前可用集，task 恒被排除（§1 R2）。
import { randomUUID } from 'node:crypto';
import type { ChatClient, ChatMessage } from '../kernel/types.ts';
import type { ToolDef } from '../kernel/plugin.ts';
import type { App } from '../kernel/app.ts';
import { runTurn } from './agentloop.ts';
import type { SubagentResult, SubagentSpec, SubagentStatus } from './subagent.types.ts';

/** 只读缺省集（specs/subagent.md §0） */
export const READONLY_DEFAULT_TOOLS = ['read', 'glob', 'grep', 'web_fetch'] as const;

/** task 工具名：子 Agent 的工具列表恒不含它（深度上限 1，§1 R2） */
export const TASK_TOOL_NAME = 'task';

/**
 * 有效工具集（§0/§3 R1）：声明集 ∩ 父当前可用集；task 恒排除、未知名字静默收窄。
 * 判定以父侧工具声明为准——不在交集里的 ToolDef 根本不存在，无从越权。
 */
export function effectiveToolSet(spec: SubagentSpec, availableTools: ToolDef[]): ToolDef[] {
  const byName = new Map(availableTools.map((t) => [t.name, t]));
  const declared = spec.tools ?? READONLY_DEFAULT_TOOLS;
  const out: ToolDef[] = [];
  for (const name of new Set(declared)) {
    if (name === TASK_TOOL_NAME) continue;
    const tool = byName.get(name);
    if (tool) out.push(tool);
  }
  return out;
}

/** 子 Agent 的系统提示（§2 R1 实现期细化）：固定框定，不是父系统提示词全文，
 * 不注入长期记忆与技能索引——需要背景由父在 prompt 中显式携带。 */
export function subagentSystemPrompt(): string {
  return [
    '你是主 Agent 经 task 工具派生的深度 1 子智能体，在共享工作目录内独立完成一个子任务。',
    '约束：',
    '- 没有 task 工具，不能再派生子智能体；只使用提供的工具。',
    '- 不与用户交互：提问无人回答，按已有信息完成任务。',
    '输出要求：第一行写一句话总结；如有多条发现，用 "- " 开头的列表逐条给出。',
  ].join('\n');
}

/** 子循环组装依赖（§8）：与父相同的 TurnDeps 组装面，壳在接线期提供 */
export interface SubagentDeps {
  /** 父 provider：子 Agent 复用同一端点与模型 */
  provider: ChatClient;
  /** 父 Agent 当前可用工具全集（含 MCP 桥接）；每次派生取当前值（§3 R1） */
  availableTools: ToolDef[];
  /** 父 App：planMode 引用与写白名单随父配置生效（§3 R2/R5） */
  app?: App;
  /** 父级取消信号级联（§5 R1） */
  signal?: AbortSignal;
  /** 本次 task 调用的 call_id（壳从父流 tool_call 事件捕获后注入，§8）；
   * 缺省自生成（登记偏差：审计中可见 task- 前缀） */
  parentCallId?: string;
}

/**
 * 运行一个深度 1 子智能体，返回结构化结果（§6）。
 * 子 Agent 的中间消息只存在于本函数的局部 messages，不回流父上下文（§2 R2）。
 */
export async function runSubagent(spec: SubagentSpec, deps: SubagentDeps): Promise<SubagentResult> {
  const tools = effectiveToolSet(spec, deps.availableTools);
  // §2 R1：不继承父会话任何消息——局部新建，函数返回即丢弃
  const messages: ChatMessage[] = [
    { role: 'system', content: subagentSystemPrompt() },
    { role: 'user', content: spec.prompt },
  ];

  let status: SubagentStatus = 'ok';
  let errorMessage: string | undefined;
  try {
    await runTurn(messages, {
      provider: deps.provider,
      tools,
      app: deps.app,
      signal: deps.signal,
    });
  } catch (e) {
    status = 'error';
    errorMessage = (e as Error).message;
  }

  // §6 R2：summary = 最终回复首行；error 携带错误要点
  const finalText = [...messages].reverse().find((m) => m.role === 'assistant' && m.content)?.content ?? '';
  const summary =
    status === 'error' ? `子任务出错：${errorMessage}` : String(finalText).split('\n')[0] || '（子智能体没有输出总结）';

  const result: SubagentResult = {
    status,
    summary,
    findings: [],
    files_touched: [],
    usage: { prompt_tokens: 0, completion_tokens: 0 },
  };
  return result;
}

/** 接线期兜底：壳未捕获到 task 调用的 call_id 时自生成（§8 登记偏差） */
export function fallbackCallId(): string {
  return `task-${randomUUID()}`;
}
