# Subagent —— 子智能体派生与运行契约

一句话：`task` 工具派生的深度 1 子 Agent——上下文隔离、权限只降不升、
预算内自治、取消级联、结构化回传；父 Agent 是唯一编排者。

状态：**draft**（2026-10-25，v0.6 Z4 起草）。由 feat/subagent（B）在实现期细化，
定稿前实现以本稿为准；实现与规范冲突时按写作约定 1 裁决（改代码或改规格）。
权威出处（定稿后回填）：`impls/typescript/src/plugins/tools/task.ts`、
`impls/typescript/src/core/subagent*.ts`。规范锚：ADR-005。

## 0. 词汇

- **父 Agent / 子 Agent**：发起 task 调用的循环 / 被 task 派生的循环。
- **声明工具集**：`tools` 参数命名的工具名集合；缺省 = 只读缺省集。
- **只读缺省集**：`read / glob / grep / web_fetch`。
- **有效工具集**：声明工具集 ∩ 父 Agent 当前可用集合（含 MCP 桥接工具时同样取交集）。

## 1. 派生

- **R1** 子智能体经 `task` 工具派生，参数 `{description, prompt, tools?, budget?}`；
  `description` 一句话（进事件与审计），`prompt` 是子 Agent 的完整任务指令。
- **R2 深度上限 1**：子 Agent 的工具列表不含 `task`——子 Agent 不能再派生。
- **R3** 一次模型回复中的多个 task 调用：只读子 Agent 最多 3 个并发；有效工具集
  含任何写类工具（write/edit/apply_patch/bash 等）的子 Agent **串行**执行。
- **R4** `TCODE_SUBAGENT=off`（默认）时 `task` 不注册——不注册即不占工具位，
  既有行为逐字节不变。

反例：子 Agent 回复中请求 `task` → 未知工具处理（不发 tool_call 事件、走既有
未知工具路径）；声明集包含父 Agent 没有的工具 → 静默收窄（事件里记录有效集）。

## 2. 上下文

- **R1** 子 Agent 的消息 = `system`（系统提示 + 只读任务框定）+ `user(prompt)` 起步，
  **不继承父会话任何消息、任何工具结果、任何记忆注入之外的状态**。
- **R2** 父 Agent 收到的只有结构化 `SubagentResult`（见 §6），子 Agent 的中间消息
  不进父上下文；父级 Token 账目只增 `SubagentResult.usage` 汇总一次。
- **R3** 子 Agent 与父 Agent 共享工作目录（cwd）；无独立沙箱、无 worktree。

反例：子 Agent 首个模型请求里出现父会话的用户消息 / 工具结果 = 违反 R1；
子 Agent 的 tool_result 逐条回流父上下文 = 违反 R2（只允许 summary/findings）。

## 3. 权限

- **R1 权限只降不升**：有效工具集 = 声明集 ∩ 父 Agent 当前可用集合（Plan Mode、
  yolo、白名单都在"父当前可用"里生效）。
- **R2** Plan Mode 下派生的子 Agent 同样只读（写类工具被拒，语义与父一致）。
- **R3** 需要审批的工具：审批请求**冒泡**到父级审批闸（web 壳同一张审批卡片、
  exec 下按 `--approval never` 判定）；`never` 时直接拒绝执行。
- **R4** 父级 scoped / always 授权**不自动下传**：子 Agent 首次触类工具仍走 R3
  的冒泡审批；父会话内已 scoped 的工具对子 Agent 不免审。
- **R5** 子 Agent 的写类工具调用必须过父 Agent 的同一写白名单判定
  （pathguard 语义不变）。

反例：声明 `write` 但父在 Plan Mode → 子 Agent 无 write；声明 `bash` + 父已对
`bash` always → 子 Agent 调 bash 仍须冒泡审批（R4）；子 Agent 经 MCP 工具间接
获得父没有的能力 → R1 交集已含 MCP 桥接工具，不在交集即不可用。

## 4. 预算

- **R1** 独立预算 `SubagentBudget`：`maxRounds`（默认 8）、`maxTokens`
  （输入+输出合计，provider usage 为准；0 = 不限）、`timeoutMs`（墙钟）。
- **R2** 轮次到限：走既有强制总结路径收尾，`status: 'limit'`（turn_end 仍为
  completed，由 limit 事件表达——与 agent-loop R2 同构）。
- **R3** Token 到限：当前轮执行完后不再发起下一轮，`status: 'limit'`。
- **R4** 子 Agent 的治理（清理→压缩→裁剪）与父同规则，预算独立计算。

反例：子 Agent 超限后继续请求模型；超限返回空 summary（必须带已完成部分的
结论）；子 Agent 轮次计入父级 maxToolRounds（各自独立计）。

## 5. 取消与超时

- **R1** 父级 AbortSignal 级联到子 Agent：父取消 → 所有子 Agent 在 1 个工具调用
  内停止，`status: 'cancelled'`。
- **R2** 超时（timeoutMs 到）：AbortSignal 触发，返回已完成的部分结论，
  `status: 'timeout'`。
- **R3** **不重试**有副作用的子任务：task 工具自身不自动重试；重试是父 Agent
  经模型决策显式再派生（新身份、预算重置）。

反例：父取消后子 Agent 仍在跑模型请求或工具；超时后返回 `status:'error'`
（应为 timeout）；task 工具内部吞掉取消转 error（必须保留 cancelled 语义）。

## 6. 结果

- **R1** `SubagentResult { status, summary, findings[], files_touched[], usage }`；
  status 五值：`ok | limit | timeout | error | cancelled`。
- **R2** `summary` 截断上限（实现定稿，建议 2000 字符）；error 时 summary 携带
  错误要点；cancelled/timeout 时为已完成部分的一句话结论。
- **R3** `usage` 是子 Agent 全部模型调用的 provider usage 汇总；父级总量 = 父自身
  + Σ子 usage，**恰好计一次**。
- **R4** 单个子 Agent 失败不导致父轮崩溃：task 工具把任何子级异常归一为
  `status:'error'` 的结果返回给模型。

反例：子 Agent 崩溃把异常上抛到父轮（违反 R4）；usage 在父级重复计入
（事件流里子事件已带 usage、父级再汇总一次 = 重复，汇总口径见 §8）。

## 7. 事件

- **R1** 子 Agent 事件是既有 `AgentEvent` 词汇，不新增类型；JSONL 导出按
  specs/event.md「JSONL 导出」：`depth=1`、`parent_call_id=<task 调用的 call_id>`。
- **R2** task 工具自身产生 `tool_call` / `tool_result` 事件（父流），tool_result
  summary 为 `SubagentResult.summary` 首行。
- **R3** Web 工作台对 `depth=1` 事件默认折叠显示（只用已有 CSS 类，不做新 UI）。

反例：为子 Agent 发明新事件类型；子事件缺 depth/parent_call_id；
子 Agent 的 usage 事件与父级汇总并存导致双计（R2 的 tool_result 已承载汇总）。

## 8. 依赖方向与接线

- 类型住 `src/core/subagent.types.ts`（第 0 阶段冻结）；实现住
  `src/core/subagent*.ts` + `src/plugins/tools/task.ts`；接线（注册 task、子循环
  接入 runAgentLoop、`TCODE_SUBAGENT` 开关生效）由主线程在第 4 阶段完成。
- task 工具不直接 import agentloop 内部状态；子循环经与父相同的 TurnDeps
  组装面构造（中间件固定管线：planMode → 用户中间件 → permission）。

## 9. 一致性场景（draft）

- SC-011A 上下文隔离：子 Agent 首个请求不含父会话消息。
- SC-011B 权限不升级：Plan Mode 下声明写工具的子 Agent 无法写；授权不下传。
- SC-011C 取消级联：父取消 → 子 Agent 在 1 个工具调用内停止。
- 三场景 maturity=draft，Python 登记 ALLOW_DIFF；红操演练：移除权限交集代码
  → SC-011B 必须转红。

## 反例清单（对抗式审查入口）

- 子 Agent 经 bash / MCP / web_fetch 间接获得父没有的能力（R1/§3 反例覆盖）。
- 父取消后子 Agent 未停（§5 R1）。
- 子 Agent 再派生（§1 R2）。
- usage 双计 / 漏计（§6 R3）。
- `TCODE_SUBAGENT=off` 时任何可观测行为变化（§1 R4）。
