// 子智能体接口类型（specs/subagent.md §0/§4/§6 的代码投影，ADR-005）：
// 只有类型，没有实现——实现与接线由 feat/subagent（B）实现、主线程第 4 阶段合并。
// 本文件在第 0 阶段冻结（v06-base），B 如需变更走集成请求改 specs 后再改这里。

/** task 工具参数（specs/subagent.md §1 R1） */
export interface SubagentSpec {
  /** 一句话任务描述：进事件与审计，不进子 Agent 上下文 */
  description: string;
  /** 子 Agent 的完整独立任务指令；不继承父会话任何消息 */
  prompt: string;
  /** 声明工具集（工具名列表）；缺省 = 只读缺省集 read/glob/grep/web_fetch。
   * 有效工具集 = 声明集 ∩ 父 Agent 当前可用集合（权限只降不升）。 */
  tools?: string[];
  /** 预算覆盖；缺省字段按 SubagentBudget 注释取默认值 */
  budget?: Partial<SubagentBudget>;
}

/** 子 Agent 独立预算（specs/subagent.md §4；默认值以 specs 为准） */
export interface SubagentBudget {
  /** 轮次上限（默认 8）：超限走强制总结收尾，status='limit' */
  maxRounds: number;
  /** Token 上限（输入+输出合计，provider usage 为准）；0 = 不限 */
  maxTokens: number;
  /** 墙钟截止毫秒数：超时返回已完成的部分结论，status='timeout' */
  timeoutMs: number;
}

export type SubagentStatus = 'ok' | 'limit' | 'timeout' | 'error' | 'cancelled';

/** task 工具回传给父 Agent 的结构化结果（specs/subagent.md §6）；
 * 中间消息不回流父上下文，父级 Token 只增这里的 usage 汇总一次。 */
export interface SubagentResult {
  status: SubagentStatus;
  /** 一句话总结：ok=结论；limit/timeout/cancelled=已完成部分结论；error=错误要点 */
  summary: string;
  /** 结构化发现列表（供父 Agent 汇总） */
  findings: string[];
  /** 子 Agent 声明触碰过的文件路径 */
  files_touched: string[];
  /** 子 Agent 全部模型调用的 provider usage 汇总 */
  usage: { prompt_tokens: number; completion_tokens: number };
  /** 收窄后的有效工具集（§6 R5 实现期细化，B-REQ-1）：经 tool_result 事件
   * output 对审计可见——落实 §1 反例"事件里记录有效集"。可选：只增不改契约字段。 */
  effective_tools?: string[];
}
