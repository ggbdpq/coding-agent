// task 工具：派生深度 1 子智能体（specs/subagent.md §1，ADR-005）。
// 工厂形态：接线期由壳以 createTaskTool(wiring) 注册（TCODE_SUBAGENT=on 才注册，
// off 时工具不存在、既有行为不变，§1 R4）；开发期测试直接构造（AGENTS.md 本地替身）。
// 工具只负责参数校验与结果回传（§6 R4）：任何子级异常归一为 status:'error' 的
// 结果文本，不上抛——单个子 Agent 失败不导致父轮崩溃。
import { definePlugin, type ToolDef } from '../../kernel/plugin.ts';
import type { App } from '../../kernel/app.ts';
import { runSubagent, fallbackCallId, TASK_TOOL_NAME, type SubagentDeps } from '../../core/subagent.ts';
import type { PermissionDecision, PermissionRequest } from '../../core/permission.ts';
import type { SubagentBudget, SubagentResult, SubagentSpec } from '../../core/subagent.types.ts';

/** task 工具的接线依赖（§8）：壳在 I3 注册时提供；测试直接构造 */
export interface TaskWiring {
  /** 父 App：planMode / 写白名单 / registry（可用工具集缺省来源） */
  app: App;
  /** 交互壳的原始审批询问（§3 R3 冒泡目标）；exec / --approval never 不提供
   * （需审批工具在子 Agent 内直接拒绝）。父 yolo/always/scoped 不经此通道下传，
   * 应答不写回父会话授权状态（见 subagent.ts 的 check 闸） */
  ask?: (req: PermissionRequest) => Promise<PermissionDecision>;
  /** 本次 task 调用的 call_id 获取器（壳从父流 tool_call{name:'task'} 事件捕获）；
   * 返回 undefined 时运行器自生成（§8 登记偏差） */
  parentCallId?: () => string | undefined;
  eventsJsonl?: SubagentDeps['eventsJsonl'];
  /** 父当前可用工具集来源；缺省 = registry 工具 + MCP 桥接工具（§3 R1 交集的右侧） */
  availableTools?: () => ToolDef[];
}

/**
 * 交互壳注入原始审批询问的槽位（B-REQ-2 的最小接缝）：交互壳（repl/web）在自己
 * 的 ask 建好后赋值，task 工具经 wiring.ask 转发到这里。进程内单壳、槽位在
 * main.ts 注册 task 之前由壳填充；exec 不填充 → 子 Agent 需审批工具直接拒绝。
 */
export const subagentApprovalSlot: {
  ask?: (req: PermissionRequest) => Promise<PermissionDecision>;
} = {};

/** 参数校验：非法入参返回错误文本（不派生、不占模型轮次之外的开销） */
function parseSpec(args: Record<string, unknown>): SubagentSpec | string {
  const description = args.description;
  const prompt = args.prompt;
  if (typeof description !== 'string' || !description.trim()) {
    return '错误：task 需要 description（一句话任务描述）';
  }
  if (typeof prompt !== 'string' || !prompt.trim()) {
    return '错误：task 需要 prompt（子任务的完整独立指令）';
  }
  let tools: string[] | undefined;
  if (args.tools !== undefined) {
    if (!Array.isArray(args.tools) || args.tools.some((t) => typeof t !== 'string')) {
      return '错误：tools 必须是工具名字符串数组';
    }
    tools = args.tools as string[];
  }
  let budget: Partial<SubagentBudget> | undefined;
  if (args.budget !== undefined) {
    if (typeof args.budget !== 'object' || args.budget === null || Array.isArray(args.budget)) {
      return '错误：budget 必须是对象（maxRounds/maxTokens/timeoutMs）';
    }
    const raw = args.budget as Record<string, unknown>;
    budget = {};
    for (const key of ['maxRounds', 'maxTokens', 'timeoutMs'] as const) {
      const v = raw[key];
      if (v === undefined) continue;
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) {
        return `错误：budget.${key} 必须是非负整数`;
      }
      budget[key] = v;
    }
  }
  return { description, prompt, ...(tools ? { tools } : {}), ...(budget ? { budget } : {}) };
}

/** task 工具返回给父模型的文本：首行 = summary（§7 R2 的 tool_result.summary 依赖），
 * 次行起 = SubagentResult 完整 JSON（审计与模型的结构化口径）。 */
export function formatSubagentResult(result: SubagentResult): string {
  return `${result.summary}\n${JSON.stringify(result)}`;
}

export function createTaskTool(wiring: TaskWiring): ToolDef {
  return definePlugin({
    name: TASK_TOOL_NAME,
    kind: 'tool',
    description:
      '派生一个深度 1 的子智能体执行独立子任务（搜索定位、多文件阅读等），返回结构化总结。' +
      '子智能体不继承本会话上下文，权限不高于当前会话；含写类工具时串行执行。一次回复可声明多个 task（只读最多 3 个并发）。',
    parameters: {
      type: 'object',
      properties: {
        description: { type: 'string', description: '一句话任务描述：进事件与审计，不进子 Agent 上下文' },
        prompt: { type: 'string', description: '子 Agent 的完整独立任务指令（不继承父会话消息，需要的背景写在 prompt 里）' },
        tools: {
          type: 'array',
          items: { type: 'string' },
          description: '声明工具集；缺省只读集 read/glob/grep/web_fetch。有效工具集 = 声明集 ∩ 当前可用集合（权限只降不升）',
        },
        budget: {
          type: 'object',
          properties: {
            maxRounds: { type: 'number', description: '子 Agent 轮次上限（默认 8）' },
            maxTokens: { type: 'number', description: 'Token 上限（输入+输出合计，provider usage；0=不限）' },
            timeoutMs: { type: 'number', description: '墙钟超时毫秒；0=不限' },
          },
        },
      },
      required: ['description', 'prompt'],
    },
    // 派生本身不是写操作：子 Agent 的写类调用各自过父级同一审批闸（§3）
    needsPermission: false,
    preview: (a) => `派生子智能体：${String(a.description ?? '')}`,
    async run(args, signal) {
      const spec = parseSpec(args);
      if (typeof spec === 'string') return spec;
      const deps: SubagentDeps = {
        provider: wiring.app.provider,
        availableTools: wiring.availableTools
          ? wiring.availableTools()
          : [...wiring.app.registry.tools(), ...(wiring.app.mcpTools?.() ?? [])],
        app: wiring.app,
        ...(signal ? { signal } : {}),
        ...(wiring.ask ? { ask: wiring.ask } : { ask: (req) => subagentApprovalSlot.ask?.(req) ?? Promise.resolve('deny' as const) }),
        parentCallId: wiring.parentCallId?.() ?? fallbackCallId(),
        eventsJsonl: wiring.eventsJsonl,
      };
      let result: SubagentResult;
      try {
        result = await runSubagent(spec, deps);
      } catch (e) {
        // §6 R4：任何子级异常归一为 error 结果，父轮不崩
        result = {
          status: 'error',
          summary: `子任务出错：${(e as Error).message}`,
          findings: [],
          files_touched: [],
          usage: { prompt_tokens: 0, completion_tokens: 0 },
        };
      }
      return formatSubagentResult(result);
    },
  });
}

// 与其他工具不同，task 的默认导出是工厂而非插件实例：注册需要壳的接线依赖
// （§8），TCODE_SUBAGENT=on 时由主线程 createTaskTool(wiring) 注册。
export default createTaskTool;
