// 子智能体运行器（specs/subagent.md，ADR-005）：task 工具派生的深度 1 子循环。
// 组装面与父一致：runTurn + 固定中间件管线（planMode → 用户中间件 → permission），
// 不 import agentloop 内部状态；接线（注册 task、TCODE_SUBAGENT 开关生效）由
// 主线程第 4 阶段完成（docs/integration-requests/B.md）。
// 权限只降不升（§3）：有效工具集 = 声明集 ∩ 父当前可用集，task 恒被排除（§1 R2）。
import { randomUUID } from 'node:crypto';
import type { AgentEvent, ChatClient, ChatMessage } from '../kernel/types.ts';
import type { ToolDef } from '../kernel/plugin.ts';
import type { App } from '../kernel/app.ts';
import { runTurn, type TurnDeps } from './agentloop.ts';
import type { TurnMiddleware } from './middleware.ts';
import { governanceMiddleware, newCompactBudget } from './governance.ts';
import type { PermissionDecision, PermissionRequest } from './permission.ts';
import { createEventsJsonlSink } from './eventsjsonl.ts';
import type { SubagentBudget, SubagentResult, SubagentSpec, SubagentStatus } from './subagent.types.ts';

/** 只读缺省集（specs/subagent.md §0） */
export const READONLY_DEFAULT_TOOLS = ['read', 'glob', 'grep', 'web_fetch'] as const;

/** 子 Agent 独立预算缺省值（§4 R1）：maxRounds=8；maxTokens/timeoutMs 0=不限 */
export const DEFAULT_SUBAGENT_BUDGET: SubagentBudget = { maxRounds: 8, maxTokens: 0, timeoutMs: 0 };

/** summary 截断上限（§6 R2 定稿：2000 字符） */
export const MAX_SUMMARY_CHARS = 2000;

/** findings 最多条数（§6 R5：最终回复的 "- " 列表行） */
const MAX_FINDINGS = 10;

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
  /** 交互壳的原始审批询问（§3 R3 冒泡目标，同一张审批卡片）；缺省 = 无询问通道
   * （exec / --approval never）→ 需审批工具直接拒绝。父的 yolo/always/scoped
   * 一律不作为子的免审依据（R4 授权不下传），应答的 always/scoped 只对本次生效、
   * 不写回父会话授权状态。 */
  ask?: (req: PermissionRequest) => Promise<PermissionDecision>;
  /** 本次 task 调用的 call_id（壳从父流 tool_call 事件捕获后注入，§8）；
   * 缺省自生成（登记偏差：审计中可见 task- 前缀） */
  parentCallId?: string;
  /** 子事件出口（§7 R3：壳/web 折叠显示通道）。消费者不得把子事件写回父级
   * depth=0 的 JSONL——子流 JSONL 由本运行器经 eventsJsonl 直接落盘（防双计）。 */
  onSubEvent?: (ev: AgentEvent) => void;
  /** --events-jsonl 导出（§7 R1）：子事件按 depth=1、parent_call_id=<call_id>
   * 追加到同一文件（复用 core/eventsjsonl 既有实现，R12 逐行追加不截断）。 */
  eventsJsonl?: { path: string; sessionId: string };
}

/**
 * 运行一个深度 1 子智能体，返回结构化结果（§6）。
 * 子 Agent 的中间消息只存在于本函数的局部 messages，不回流父上下文（§2 R2）。
 */
export async function runSubagent(spec: SubagentSpec, deps: SubagentDeps): Promise<SubagentResult> {
  const tools = effectiveToolSet(spec, deps.availableTools);
  const callId = deps.parentCallId ?? fallbackCallId();
  // §2 R1：不继承父会话任何消息——局部新建，函数返回即丢弃
  const messages: ChatMessage[] = [
    { role: 'system', content: subagentSystemPrompt() },
    { role: 'user', content: spec.prompt },
  ];

  // §7：子流事件——既有 AgentEvent 词汇，不新增类型；JSONL 按导出契约追加（depth=1）
  const jsonlSink = deps.eventsJsonl
    ? createEventsJsonlSink(deps.eventsJsonl.path, { id: deps.eventsJsonl.sessionId, depth: 1, parentCallId: callId })
    : null;
  const emitSub = (ev: AgentEvent): void => {
    jsonlSink?.(ev);
    deps.onSubEvent?.(ev);
  };
  emitSub({ type: 'turn_start', id: randomUUID() });
  emitSub({ type: 'user', text: spec.prompt });

  // §3 R3 冒泡：子循环的权限闸 = 父壳原始审批询问；无询问通道直接拒绝。
  // 不复用父级 createPermissionGate（那会继承 yolo/grants 免审，违反 R4）；
  // 白名单免审由 agentloop 的 permission 中间件先于本闸判定（deps.app 随父配置，R5）。
  const check: TurnDeps['check'] = async (toolName, preview, grantKey) => {
    if (!deps.ask) return false; // exec / --approval never：无询问通道 → 直接拒绝（R3）
    const decision = await deps.ask({
      tool: toolName,
      preview,
      ...(grantKey ? { grantKey, grantLabel: grantLabelFor(grantKey) } : {}),
    });
    // allow/always/scoped 都只放行本次调用；不写回父会话 yolo/grants（R4 细化）
    return decision !== 'deny';
  };

  let status: SubagentStatus = 'ok';
  let errorMessage: string | undefined;

  // §4 R1：独立预算（缺省字段按 DEFAULT_SUBAGENT_BUDGET），与父级轮次互不计入
  const budget: SubagentBudget = { ...DEFAULT_SUBAGENT_BUDGET, ...(spec.budget ?? {}) };
  // §5 R2：墙钟超时——独立 controller，到点 abort；与父级信号 any 组合后级联
  const timeoutController = new AbortController();
  const timeoutTimer =
    budget.timeoutMs > 0 ? setTimeout(() => timeoutController.abort(), budget.timeoutMs) : undefined;
  const signal = deps.signal ? AbortSignal.any([deps.signal, timeoutController.signal]) : timeoutController.signal;
  // §6 R3：usage 汇总含全部模型调用（provider usage 口径，prompt/completion 分别求和）；
  // 也是 Token 预算的判定输入（§4 R3）
  const usage = { prompt_tokens: 0, completion_tokens: 0 };
  let modelCalls = 0;
  let tokenLimitHit = false;
  let roundsLimitSeen = false;
  // §6 R5：files_touched = 写类工具调用参数中的 file_path 去重（bash 不解析，登记口径）
  const filesTouched: string[] = [];
  const toolByName = new Map(tools.map((t) => [t.name, t]));

  // §4 R3：Token 到限——当前轮执行完后不再发起下一轮（beforeModel 判定跳强制总结）。
  // 事件词汇 limit.kind 无 tokens 取值（B-REQ-1 口径），不发 limit 事件，由 status 承载。
  const tokenBudgetMiddleware: TurnMiddleware = {
    name: 'subagentTokenBudget',
    async beforeModel() {
      if (budget.maxTokens > 0 && usage.prompt_tokens + usage.completion_tokens >= budget.maxTokens) {
        tokenLimitHit = true;
        return { jumpTo: 'summarize' };
      }
    },
  };

  try {
    await runTurn(messages, {
      provider: deps.provider,
      tools,
      app: deps.app,
      signal,
      check,
      // §7 R1：子事件转发（既有词汇原样；壳订阅 onSubEvent 或读 JSONL）
      onText: (delta) => emitSub({ type: 'text_delta', delta }),
      onToolCall: (callId2, name, args) => {
        emitSub({ type: 'tool_call', call_id: callId2, name, args });
        // §6 R5：写类工具的 file_path 记入 files_touched（声明即记，见 B-REQ-1 §6 R5）
        const tool = toolByName.get(name);
        const p = args.file_path;
        if (tool?.needsPermission && typeof p === 'string' && p && !filesTouched.includes(p)) {
          filesTouched.push(p);
        }
      },
      onToolResult: (callId2, name, result, ms) =>
        emitSub({ type: 'tool_result', call_id: callId2, name, summary: result.split('\n')[0], output: result, ms }),
      onToolError: (e) => emitSub({ type: 'tool_error', ...e }),
      onUsage: (u) => {
        modelCalls++;
        usage.prompt_tokens += u.prompt_tokens;
        usage.completion_tokens += u.completion_tokens;
        emitSub({ type: 'usage', ...u }); // 子 usage 只进子流（§2 R2 防双计）
      },
      onEvent: (ev) => {
        if (ev.type === 'limit') roundsLimitSeen = true; // §4 R2：轮次到限（agentloop 既有事件）
        emitSub(ev); // 治理/限额事件原样进子流
      },
      // §4 R4：治理与父同规则（清理→压缩→裁剪，阈值共用 contextLimit），压缩预算独立实例；
      // E1 消融关闭轮内治理时不挂（与父一致）。Token 预算紧随其后。
      middleware: [
        ...(deps.app?.config.ablation?.midturnGovernance === false ? [] : [governanceMiddleware({ compactBudget: newCompactBudget() })]),
        tokenBudgetMiddleware,
      ],
      maxRounds: budget.maxRounds,
    });
  } catch (e) {
    const err = e as Error;
    if (err.name === 'AbortError') {
      // §5 R1/R2：保留取消语义，不吞成 error。父级级联优先判 cancelled；
      // 仅超时 controller 触发判 timeout（两者同时触发时 cancelled 胜出——父级意图优先）。
      status = timeoutController.signal.aborted && !deps.signal?.aborted ? 'timeout' : 'cancelled';
    } else {
      status = 'error';
      errorMessage = err.message;
    }
  } finally {
    if (timeoutTimer !== undefined) clearTimeout(timeoutTimer); // 不给测试进程留悬挂句柄
  }
  if (status === 'ok' && (roundsLimitSeen || tokenLimitHit)) status = 'limit';

  // §7 + B-REQ-1 终态口径：子流 turn_end 用既有三值——正常/到限 completed、
  // 取消/超时 aborted、异常 error（不发明新终态值）
  if (status === 'error') {
    emitSub({ type: 'turn_end', reason: 'error', error: errorMessage });
  } else if (status === 'cancelled' || status === 'timeout') {
    emitSub({ type: 'turn_end', reason: 'aborted' });
  } else {
    emitSub({ type: 'turn_end', reason: 'completed' });
  }

  // §6 R2：summary = 最终回复首行（截断 2000）；error 携带错误要点；
  // cancelled/timeout = 已完成部分结论
  const finalMsg = [...messages].reverse().find((m) => m.role === 'assistant' && m.content);
  const finalText = String(finalMsg?.content ?? '');
  const firstLine = finalText.split('\n')[0] || '';
  const summary =
    status === 'error'
      ? `子任务出错：${errorMessage}`
      : status === 'timeout'
        ? firstLine || `（超时中止：已完成 ${modelCalls} 次模型调用）`
        : status === 'cancelled'
          ? firstLine || `（取消中止：已完成 ${modelCalls} 次模型调用）`
          : firstLine || '（子智能体没有输出总结）';
  const truncated = summary.slice(0, MAX_SUMMARY_CHARS);

  // §6 R5：findings = 最终回复中 "- " 开头的列表行（去 "- " 前缀与空白，最多 10 条）
  const findings = finalText
    .split('\n')
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2).trim())
    .filter((line) => line.length > 0)
    .slice(0, MAX_FINDINGS);

  const result: SubagentResult = {
    status,
    summary: truncated,
    findings,
    files_touched: filesTouched,
    usage: { prompt_tokens: usage.prompt_tokens, completion_tokens: usage.completion_tokens },
    effective_tools: tools.map((t) => t.name), // §6 R5：收窄后的有效集进审计
  };
  return result;
}

/** scoped 选项文案（与 core/permission.ts grantLabelFor 同契约：UI 提示用；
 * 语义权威在该文件，此处只为冒泡请求补齐展示字段） */
function grantLabelFor(grantKey: string): string {
  return grantKey.startsWith('bash:')
    ? `本会话允许 ${grantKey.slice('bash:'.length)} 命令`
    : `本会话允许所有 ${grantKey}`;
}

/** 接线期兜底：壳未捕获到 task 调用的 call_id 时自生成（§8 登记偏差） */
export function fallbackCallId(): string {
  return `task-${randomUUID()}`;
}

// —— 批调度（§1 R3）——

/** 只读子 Agent 的并发上限 */
export const MAX_READONLY_CONCURRENCY = 3;

/**
 * 写类子 Agent 判定（§0 实现期细化）：声明集 ∩ 父可用集内出现任何
 * needsPermission=true 的工具即为写类（判定以父侧工具声明为准，无第二份名单）。
 */
export function isWriteLikeSpec(spec: SubagentSpec, availableTools: ToolDef[]): boolean {
  return effectiveToolSet(spec, availableTools).some((t) => t.needsPermission === true);
}

/**
 * 一次模型回复中多个 task 调用的批执行入口（§1 R3）：
 * - 批内出现任一写类子 Agent → 全批互斥串行（写类不与任何子 Agent 重叠；
 *   共享工作区并行写必然冲突，ADR-005 否决方案）；
 * - 否则只读子 Agent 最多 MAX_READONLY_CONCURRENCY 个并发，结果按声明顺序回传。
 * 接线说明：当前 agentloop 顺序 await 各工具，批执行到达此处时实际并发=1，
 * 上限语义仍被满足；真并行是否接入由主线程第 4 阶段决策（B-REQ-2 口径）。
 */
export async function scheduleSubagents(
  specs: SubagentSpec[],
  deps: SubagentDeps,
  callIds?: string[]
): Promise<SubagentResult[]> {
  const results: SubagentResult[] = new Array(specs.length);
  const runAt = async (i: number): Promise<void> => {
    results[i] = await runSubagent(specs[i], {
      ...deps,
      parentCallId: callIds?.[i] ?? deps.parentCallId,
    });
  };
  const writeLike = specs.some((s) => isWriteLikeSpec(s, deps.availableTools));
  if (writeLike) {
    for (let i = 0; i < specs.length; i++) await runAt(i);
    return results;
  }
  let next = 0;
  const workers = Array.from({ length: Math.min(MAX_READONLY_CONCURRENCY, specs.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= specs.length) return;
      await runAt(i);
    }
  });
  await Promise.all(workers);
  return results;
}
