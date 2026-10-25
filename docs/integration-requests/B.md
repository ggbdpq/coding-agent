# 集成请求 —— 子智能体 B（子智能体）

> 规则：需要改所有权之外文件时（尤其 agentloop.ts / registry.ts / main.ts 的接线），
> 停止修改，在此追加条目（新的加在文件末尾），并附**完整 diff**；开发期在测试里
> 直接组装替身。主线程在第 4 阶段合并。

## 条目

<!-- 模板
### B-REQ-<n>（日期）
- 需求：接线点与内容（附 diff）
- 原因：为什么必须动所有权外文件
- 绕过：测试里如何直接组装（task 工具手工注册、子循环手工构造）
- 主线程回复：（待填：接受 / 拒绝 / 改期，理由）
-->
### B-REQ-1（2026-10-25）—— B0：specs/subagent.md 实现期细化增量
- 需求：合并以下 diff 到 `specs/subagent.md`（specs 所有权属主线程，B 只提交增量）。
  内容：写类工具判定口径、深度排除与并发调度口径、子 system 提示词构成、
  子事件只进子流（防 usage 事件层双计）、审批冒泡细化（yolo/always/scoped 一律
  不作子免审依据、应答不写回父会话授权）、白名单=R5 配置级信任、timeoutMs 缺省
  0=不限、Token 到限不发 limit 事件、子流终态用既有三值、summary 2000 字符与
  各 status 取值口径、findings/files_touched 提取规则、SubagentResult 增补可选
  字段 effective_tools、SC-011 执行口径（exec 可达面 + B 阶段本地临时接线验证）。
- 原因：specs 只读（所有权矩阵）；实现按规范先行，定稿口径必须先经主线程合并。
- 绕过：实现期以本 diff 的口径为准编码；subagent.types.ts 按同一口径增补
  effective_tools 可选字段（契约字段语义不变）。
- 主线程回复：（待填：接受 / 拒绝 / 改期，理由）

```diff
--- /tmp/b0-spec/subagent.md.orig	2026-10-25 13:32:10
+++ /tmp/b0-spec/subagent.md.new	2026-10-25 13:33:05
@@ -13,7 +13,11 @@
 - **父 Agent / 子 Agent**：发起 task 调用的循环 / 被 task 派生的循环。
 - **声明工具集**：`tools` 参数命名的工具名集合；缺省 = 只读缺省集。
 - **只读缺省集**：`read / glob / grep / web_fetch`。
-- **有效工具集**：声明工具集 ∩ 父 Agent 当前可用集合（含 MCP 桥接工具时同样取交集）。
+- **有效工具集**：声明工具集 ∩ 父 Agent 当前可用集合（含 MCP 桥接工具时同样取交集）；
+  `task` 恒被排除（R2），声明集中父侧不存在的名字静默收窄。
+- **写类工具**（实现期细化）：父侧声明 `needsPermission=true` 的工具
+  （write / edit / apply_patch / bash / memory_append 及 MCP 桥接中带逐次审批的工具）；
+  判定以父侧工具声明为准，不维护第二份名单。
 
 ## 1. 派生
 
@@ -22,6 +26,9 @@
 - **R2 深度上限 1**：子 Agent 的工具列表不含 `task`——子 Agent 不能再派生。
 - **R3** 一次模型回复中的多个 task 调用：只读子 Agent 最多 3 个并发；有效工具集
   含任何写类工具（write/edit/apply_patch/bash 等）的子 Agent **串行**执行。
+  实现期细化：串行 = 互斥——写类子 Agent 不与任何其他子 Agent 重叠执行；
+  并发上限由调度器保证。接线后 agentloop 顺序执行工具，实际并发为 1，
+  上限语义仍被满足；真并行属第 4 阶段主线程的批执行决策（集成请求登记）。
 - **R4** `TCODE_SUBAGENT=off`（默认）时 `task` 不注册——不注册即不占工具位，
   既有行为逐字节不变。
 
@@ -32,8 +39,12 @@
 
 - **R1** 子 Agent 的消息 = `system`（系统提示 + 只读任务框定）+ `user(prompt)` 起步，
   **不继承父会话任何消息、任何工具结果、任何记忆注入之外的状态**。
+  实现期细化：`system` 是固定的子智能体框定提示词（身份/约束/输出要求），
+  不是父系统提示词全文；不注入长期记忆与技能索引——需要背景由父在 prompt 中显式携带。
 - **R2** 父 Agent 收到的只有结构化 `SubagentResult`（见 §6），子 Agent 的中间消息
   不进父上下文；父级 Token 账目只增 `SubagentResult.usage` 汇总一次。
+  实现期细化：子事件（含子 usage 事件）只进子流（depth=1 导出与壳的折叠通道），
+  绝不进父的 depth=0 事件流——与 §6 R3、§8 对齐，杜绝事件层双计。
 - **R3** 子 Agent 与父 Agent 共享工作目录（cwd）；无独立沙箱、无 worktree。
 
 反例：子 Agent 首个模型请求里出现父会话的用户消息 / 工具结果 = 违反 R1；
@@ -46,23 +57,37 @@
 - **R2** Plan Mode 下派生的子 Agent 同样只读（写类工具被拒，语义与父一致）。
 - **R3** 需要审批的工具：审批请求**冒泡**到父级审批闸（web 壳同一张审批卡片、
   exec 下按 `--approval never` 判定）；`never` 时直接拒绝执行。
+  实现期细化：冒泡目标是父壳的原始审批询问（同一张卡片）；父的 yolo / always /
+  scoped 授权一律**不作为子 Agent 的免审依据**——exec（无询问通道）下需要审批的
+  工具直接拒绝；询问应答的 always / scoped 只对本次调用生效，不写回父会话的
+  yolo / grants（授权升级须由用户在父级亲自操作）。
 - **R4** 父级 scoped / always 授权**不自动下传**：子 Agent 首次触类工具仍走 R3
   的冒泡审批；父会话内已 scoped 的工具对子 Agent 不免审。
 - **R5** 子 Agent 的写类工具调用必须过父 Agent 的同一写白名单判定
-  （pathguard 语义不变）。
+  （pathguard 语义不变）。实现期细化：白名单（config.allowWriteDirs）是配置级信任
+  而非会话授权，随父配置对子 Agent 同样生效（skipPermission 语义一致）；
+  命中白名单的写与父一致免逐次审批，未命中走 R3 冒泡。
 
 反例：声明 `write` 但父在 Plan Mode → 子 Agent 无 write；声明 `bash` + 父已对
 `bash` always → 子 Agent 调 bash 仍须冒泡审批（R4）；子 Agent 经 MCP 工具间接
 获得父没有的能力 → R1 交集已含 MCP 桥接工具，不在交集即不可用。
+父 yolo 下子 Agent 的写类工具免审 = 违反 R3 细化（exec 下应拒绝、交互壳下应冒泡）；
+子 Agent 审批应答的 always/scoped 写回父会话授权 = 违反 R3 细化。
 
 ## 4. 预算
 
 - **R1** 独立预算 `SubagentBudget`：`maxRounds`（默认 8）、`maxTokens`
-  （输入+输出合计，provider usage 为准；0 = 不限）、`timeoutMs`（墙钟）。
+  （输入+输出合计，provider usage 为准；0 = 不限）、`timeoutMs`（墙钟；
+  实现期细化：缺省 0 = 不限）。
 - **R2** 轮次到限：走既有强制总结路径收尾，`status: 'limit'`（turn_end 仍为
-  completed，由 limit 事件表达——与 agent-loop R2 同构）。
+  completed，由 limit 事件表达——与 agent-loop R2 同构；沿用既有
+  `limit{kind:'model_calls'}` 事件）。
 - **R3** Token 到限：当前轮执行完后不再发起下一轮，`status: 'limit'`。
-- **R4** 子 Agent 的治理（清理→压缩→裁剪）与父同规则，预算独立计算。
+  实现期细化：经子循环 beforeModel 判定（provider usage 累计 ≥ maxTokens 即
+  跳强制总结）；事件词汇 `limit.kind` 无 tokens 取值，故 Token 到限**不发 limit
+  事件**，由 `status:'limit'` 承载。
+- **R4** 子 Agent 的治理（清理→压缩→裁剪）与父同规则，预算独立计算
+  （压缩预算独立实例、阈值共用 config.contextLimit）。
 
 反例：子 Agent 超限后继续请求模型；超限返回空 summary（必须带已完成部分的
 结论）；子 Agent 轮次计入父级 maxToolRounds（各自独立计）。
@@ -75,6 +100,9 @@
   `status: 'timeout'`。
 - **R3** **不重试**有副作用的子任务：task 工具自身不自动重试；重试是父 Agent
   经模型决策显式再派生（新身份、预算重置）。
+- 实现期细化：子流终态用既有三值——cancelled / timeout 的子轮 turn_end reason
+  为 `aborted`，error 为 `error`，正常与到限为 `completed`；不发明新终态值
+  （与 specs/event.md R7 词汇一致）。
 
 反例：父取消后子 Agent 仍在跑模型请求或工具；超时后返回 `status:'error'`
 （应为 timeout）；task 工具内部吞掉取消转 error（必须保留 cancelled 语义）。
@@ -83,12 +111,20 @@
 
 - **R1** `SubagentResult { status, summary, findings[], files_touched[], usage }`；
   status 五值：`ok | limit | timeout | error | cancelled`。
-- **R2** `summary` 截断上限（实现定稿，建议 2000 字符）；error 时 summary 携带
-  错误要点；cancelled/timeout 时为已完成部分的一句话结论。
-- **R3** `usage` 是子 Agent 全部模型调用的 provider usage 汇总；父级总量 = 父自身
-  + Σ子 usage，**恰好计一次**。
+- **R2** `summary` 截断上限 **2000 字符**（实现定稿）。实现期细化口径：
+  ok / limit = 最终回复的首行（截断至 2000）；error = 错误要点；
+  cancelled / timeout = 最后一条 assistant 文本的首行，无文本时为
+  「（<原因>中止：已完成 N 次模型调用）」。
+- **R3** `usage` 是子 Agent 全部模型调用的 provider usage 汇总（含强制总结调用，
+  prompt/completion 分别求和）；父级总量 = 父自身 + Σ子 usage，**恰好计一次**。
 - **R4** 单个子 Agent 失败不导致父轮崩溃：task 工具把任何子级异常归一为
   `status:'error'` 的结果返回给模型。
+- **R5**（实现期细化）`findings` = 最终回复中以 `- ` 开头的列表行（去前后空白，
+  最多 10 条）；`files_touched` = 子 Agent 写类工具调用参数中的 `file_path`
+  去重列表（apply_patch 的 diff 目标暂不解析，留待五版同步批）。
+  `SubagentResult` 增补可选字段 `effective_tools?: string[]`——收窄后的有效
+  工具集，经 task 的 tool_result 事件 output 记录（落实 §1 反例
+  "事件里记录有效集"；契约字段语义不变，只增不改）。
 
 反例：子 Agent 崩溃把异常上抛到父轮（违反 R4）；usage 在父级重复计入
 （事件流里子事件已带 usage、父级再汇总一次 = 重复，汇总口径见 §8）。
@@ -98,8 +134,11 @@
 - **R1** 子 Agent 事件是既有 `AgentEvent` 词汇，不新增类型；JSONL 导出按
   specs/event.md「JSONL 导出」：`depth=1`、`parent_call_id=<task 调用的 call_id>`。
 - **R2** task 工具自身产生 `tool_call` / `tool_result` 事件（父流），tool_result
-  summary 为 `SubagentResult.summary` 首行。
-- **R3** Web 工作台对 `depth=1` 事件默认折叠显示（只用已有 CSS 类，不做新 UI）。
+  summary 为 `SubagentResult.summary` 首行。实现期细化：tool_result 的
+  `output` = SubagentResult 完整 JSON（findings / files_touched / usage /
+  effective_tools 由此对审计可见）。
+- **R3** Web 工作台对 `depth=1` 事件默认折叠显示（只用已有 CSS 类，不做新 UI）；
+  子流与父流的接线属第 4 阶段（B 以集成请求附 diff）。
 
 反例：为子 Agent 发明新事件类型；子事件缺 depth/parent_call_id；
 子 Agent 的 usage 事件与父级汇总并存导致双计（R2 的 tool_result 已承载汇总）。
@@ -111,6 +150,10 @@
   接入 runAgentLoop、`TCODE_SUBAGENT` 开关生效）由主线程在第 4 阶段完成。
 - task 工具不直接 import agentloop 内部状态；子循环经与父相同的 TurnDeps
   组装面构造（中间件固定管线：planMode → 用户中间件 → permission）。
+  实现期细化：子循环中间件 = [治理（§4 R4，预算独立）] → [Token 预算（§4 R3）]，
+  以用户中间件身份插入固定管线；`task` 的 `parent_call_id` 由壳从父流
+  `tool_call{name:'task'}` 事件捕获后注入（工具 run 契约不带 call_id），
+  接线未提供时退化为自生成 id 并在审计中可见（登记偏差）。
 
 ## 9. 一致性场景（draft）
 
@@ -119,6 +162,11 @@
 - SC-011C 取消级联：父取消 → 子 Agent 在 1 个工具调用内停止。
 - 三场景 maturity=draft，Python 登记 ALLOW_DIFF；红操演练：移除权限交集代码
   → SC-011B 必须转红。
+- 实现期细化（执行口径）：三场景覆盖 exec 可达面——SC-011B 以"exec 下声明写类
+  工具的子 Agent 无法写 + 父 yolo 不下传 + 声明 task 的子 Agent 不能再派生"
+  表达权限不升级（Plan Mode 面由单测锁定，exec 无交互入口）；B 阶段以本地临时
+  接线（不提交）验证 TS PASS，I3 合并接线后正式生效；Python ALLOW_DIFF 经
+  runner 的 E9 前缀扩展登记。
 
 ## 反例清单（对抗式审查入口）
 
@@ -127,3 +175,5 @@
 - 子 Agent 再派生（§1 R2）。
 - usage 双计 / 漏计（§6 R3）。
 - `TCODE_SUBAGENT=off` 时任何可观测行为变化（§1 R4）。
+- 父 yolo / always / scoped 对子 Agent 免审（§3 R3 细化反例）。
+- 子 Agent 审批应答写回父会话授权状态（§3 R3 细化反例）。
```
