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
主线程回复：接受（2026-10-25，I3 已应用到 specs/subagent.md）。写类判定以父侧 needsPermission 声明为准、审批冒泡细化、Token 到限不发 limit 事件、effective_tools 增补等口径全部采纳；"exec 下子级需审批工具一律拒绝（含父 yolo）"的保守读法一并采纳——符合"权限只降不升"与 §10 对抗审查项，对 E5 消融的影响将在消融报告如实呈现。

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
### B-REQ-2（2026-10-25）—— impls/typescript 接线：注册 task、call_id 捕获、审批槽位注入、进程级 SIGINT 路由
- 需求：I3 合并以下 diff（已在本机验证 SC-011A/B/C TS PASS 后回滚，未提交）。
  - `main.ts`：TCODE_SUBAGENT=on 才注册 task（off 不注册即不占工具位，既有行为
    逐字节不变）；exec 壳从父流 tool_call{name:'task'} 事件捕获 call_id 注入
    parent_call_id；--events-jsonl 时把导出路径与会话 id 传给子流 sink（depth=1）。
  - `repl.ts`：本壳原始审批询问注入 subagentApprovalSlot（task.ts 已提交的槽位，
    B 的文件）——子 Agent 审批冒泡到同一张卡片；新增进程级 SIGINT 路由（非 TTY
    管道下 ^C 字节不触发 readline 的 SIGINT 模拟，SC-011C 需要 OS 信号路径），
    语义与 rl.on('SIGINT') 一致：确认中=拒绝本次、轮中=中止本轮、空闲=退出。
  - 说明：task.ts 的 subagentApprovalSlot 是 B 所有权内文件，已随 B9 提交；
    web 壳的折叠显示（§7 R3）属展示层，本 diff 不含，留 I3 决策。
  - 登记偏差：repl/web 未做 call_id 捕获包装（本 diff 只在 exec 捕获），交互壳下
    子事件的 parent_call_id 退化为 task-<uuid>（§8 已登记）；如需真 id，把各壳的
    emit 包一层捕获即可（约 3 行/壳）。
- 原因：main.ts / repl.ts 所有权属主线程；不接线则 SC-011 场景与真实使用无法到达。
- 绕过：开发期测试直接组装（手工注册、手工构造子循环）；一致性验证用本 diff 的
  本地未提交副本跑通后回滚。
主线程回复：接受（2026-10-25，I3 已接线并过门禁）。SIGINT 双路径语义（readline 模拟与进程级路由互斥触发）确认正确；web 壳折叠展示属展示层，本轮不做、登记在案；repl/web 下 parent_call_id 退化为 task-<uuid> 按 §8 登记偏差接受，如后续需要真 id 按 3 行/壳补捕获。

```diff
diff --git a/impls/typescript/src/main.ts b/impls/typescript/src/main.ts
index 185bd6f..4d910b2 100644
--- a/impls/typescript/src/main.ts
+++ b/impls/typescript/src/main.ts
@@ -11,6 +11,7 @@ import { runUserTurn } from './core/turn.ts';
 import { expandAtRefs } from './core/atrefs.ts';
 import { SessionStore } from './core/session.ts';
 import { createEventsJsonlSink } from './core/eventsjsonl.ts';
+import createTaskTool from './plugins/tools/task.ts';
 
 const USAGE = [
   'tcode —— 极简本地优先 coding agent',
@@ -108,6 +109,27 @@ try {
     }
   }
 
+  // 子智能体接线（B-REQ-2，第 4 阶段正式合并）：TCODE_SUBAGENT=on 才注册 task——
+  // 不注册即不占工具位，既有行为逐字节不变（specs/subagent.md §1 R4）。
+  // parentCallId：壳从父流 tool_call{name:'task'} 事件捕获（工具 run 契约不带 call_id）。
+  let taskCallId: string | null = null;
+  if (config.ablation?.subagent) {
+    registry.register(
+      createTaskTool({
+        app,
+        parentCallId: () => taskCallId ?? undefined,
+        ...(eventsJsonlPath
+          ? {
+              eventsJsonl: {
+                path: path.resolve(eventsJsonlPath),
+                sessionId: (app.store as SessionStore).currentId ?? `exec-${Date.now()}`,
+              },
+            }
+          : {}),
+      })
+    );
+  }
+
   if (shellName === 'exec') {
     if (!app.yolo.value) {
       throw new Error('exec 模式必须配合 --yolo（无交互环境无法逐次确认写操作）');
@@ -125,6 +147,7 @@ try {
       await runUserTurn(app, task, {
         emit: (ev) => {
           eventsSink?.(ev);
+          if (ev.type === 'tool_call' && ev.name === 'task') taskCallId = ev.call_id;
           switch (ev.type) {
             case 'text_delta':
               process.stdout.write(ev.delta);
diff --git a/impls/typescript/src/shell/repl.ts b/impls/typescript/src/shell/repl.ts
index 579f6b0..5e47874 100644
--- a/impls/typescript/src/shell/repl.ts
+++ b/impls/typescript/src/shell/repl.ts
@@ -5,6 +5,7 @@ import path from 'node:path';
 import { runUserTurn } from '../core/turn.ts';
 import { expandAtRefs } from '../core/atrefs.ts';
 import { createPermissionGate } from '../core/permission.ts';
+import { subagentApprovalSlot } from '../plugins/tools/task.ts';
 import { c, ellipsis } from '../kernel/ui.ts';
 import type { AgentEvent } from '../kernel/types.ts';
 import { VERSION, type App } from '../kernel/app.ts';
@@ -24,13 +25,21 @@ export async function startRepl(app: App): Promise<void> {
       process.exit(0);
     }
   });
+  // 非 TTY（管道驱动）下 ^C 字节不触发上面的 readline 模拟：进程级 SIGINT 走同一
+  // 路由（B-REQ-2）。权限确认中 = 拒绝本次；轮进行中 = 中止本轮；空闲 = 退出。
+  process.on('SIGINT', () => {
+    if (denyConfirm) denyConfirm();
+    else if (abort) abort.abort();
+    else {
+      rl.close();
+      process.exit(0);
+    }
+  });
 
   // 权限 UI 适配：把"打印预览 + 问 y/s/n/a"接进统一闸门；确认中 Ctrl+C = 注入空行 = deny。
   // grants：scoped（"本会话允许此类"）的会话内记忆，进程内、不持久化；always 仍走 yolo（R3 不变）
   const grants = new Set<string>();
-  const gate = createPermissionGate(
-    {
-      ask: async ({ tool, preview, grantKey, grantLabel }) => {
+  const askImpl = async ({ tool, preview, grantKey, grantLabel }: { tool: string; preview: string; grantKey?: string; grantLabel?: string }) => {
         const saved = abort;
         abort = null;
         denyConfirm = () => rl.write('\n');
@@ -55,11 +64,11 @@ export async function startRepl(app: App): Promise<void> {
           denyConfirm = null;
           abort = saved;
         }
-      },
-    },
-    app.yolo,
-    grants
-  );
+    };
+  const gate = createPermissionGate({ ask: askImpl }, app.yolo, grants);
+  // 子智能体审批冒泡（B-REQ-2）：task 工具经槽位转发到本壳的同一张审批卡片；
+  // 父 yolo/grants 不经此通道下传（specs/subagent.md §3 R4）
+  subagentApprovalSlot.ask = askImpl;
 
   console.log(
     [
```

### B-REQ-3（2026-10-25）—— conformance 基建：subagent 配置映射、隔离断言检查、E9 前缀、signal 步
- 需求：合并以下 diff（conformance/ 其余文件与 run.mjs 所有权属主线程）。
  - `adapters/typescript.mjs`：场景级逻辑配置 `subagent` → 实现环境变量映射
    （场景源保持零实现词，R-schema-1）。
  - `lib/normalize.mjs`：新增通用检查 `request_not_contains`（请求体不含标记），
    SC-011A 的隔离断言通道。
  - `run.mjs`：E9_TS_FIRST_PREFIXES 追加 "SC-011"（子智能体仅 TS 实现，ADR-005；
    非 TS 判 ALLOW_DIFF，复查 2026-11-18 同批）。
  - `adapters/shared.mjs`：runScripted 新增 `{ signal }` 步（管道 stdin 下 ^C 字节
    不触发 readline SIGINT，取消级联场景需真 OS 信号）。
- 原因：同上（所有权）。
- 绕过：本地未提交副本完成 SC-011A/B/C 验证与红操演练后回滚。
主线程回复：接受（2026-10-25，I3 已合并）。E9 前缀 +SC-011 与 ADR-005（子智能体仅 TS 实现）一致，复查日期沿用 2026-11-18 批次；request_not_contains 为通用检查通道；subagent 映射保持场景源零实现词。

```diff
diff --git a/conformance/adapters/shared.mjs b/conformance/adapters/shared.mjs
index c0711dd..37f1668 100644
--- a/conformance/adapters/shared.mjs
+++ b/conformance/adapters/shared.mjs
@@ -322,6 +322,13 @@ export function runScripted({ cmd, args, cwd, env, steps = [], timeoutMs = 60_00
         setTimeout(() => runStep(i + 1), 250);
         return;
       }
+      // signal 步：向进程发 OS 信号（管道 stdin 下 ^C 字节不会触发 readline 的
+      // SIGINT 模拟，取消级联场景用真信号驱动）
+      if (step.signal !== undefined) {
+        child.kill(step.signal);
+        setTimeout(() => runStep(i + 1), 250);
+        return;
+      }
       // wait 步：轮询 stdout 包含标记后继续；answer/withinMs 见函数注释
       const started = Date.now();
       poll = setInterval(() => {
diff --git a/conformance/adapters/typescript.mjs b/conformance/adapters/typescript.mjs
index 6f47b74..9bb66a6 100644
--- a/conformance/adapters/typescript.mjs
+++ b/conformance/adapters/typescript.mjs
@@ -14,13 +14,16 @@ export default {
   providerEnv(sink) {
     return { TCODE_API_KEY: "test-key", TCODE_BASE_URL: sink.url, TCODE_MODEL: "fake-model" };
   },
-  // 场景声明的逻辑配置 → 实现环境变量（context_limit / max_tool_rounds 是 spec 字段，非实现词）
+  // 场景声明的逻辑配置 → 实现环境变量（context_limit / max_tool_rounds / subagent 是 spec 字段，非实现词）
   scenarioEnv(scenario) {
     const n = scenario.input.context_limit;
     const rounds = scenario.input.max_tool_rounds;
+    const subagent = scenario.input.subagent;
     return {
       ...(n ? { TCODE_CONTEXT_LIMIT: String(n) } : {}),
       ...(rounds ? { TCODE_MAX_TOOL_ROUNDS: String(rounds) } : {}),
+      // 子智能体总开关（v0.6）：场景显式声明时才注入，缺省不设 = 实现默认 off
+      ...(subagent !== undefined ? { TCODE_SUBAGENT: subagent ? "on" : "off" } : {}),
     };
   },
   launch(scenario, { home, env }) {
diff --git a/conformance/lib/normalize.mjs b/conformance/lib/normalize.mjs
index df2cb5b..e73d0bc 100644
--- a/conformance/lib/normalize.mjs
+++ b/conformance/lib/normalize.mjs
@@ -121,6 +121,17 @@ function providerChecks(scenario, raw) {
         actual,
       });
     }
+    if (item.request_not_contains !== undefined) {
+      // 请求体（含全部消息）不含指定标记：子智能体隔离断言用（SC-011A）
+      const raw = JSON.stringify(body);
+      const hit = raw.includes(item.request_not_contains);
+      checks.push({
+        check: `request#${item.nth} 请求体不含标记`,
+        ok: !hit,
+        expected: "absent",
+        actual: hit ? "present" : "absent",
+      });
+    }
     if (item.no_dangling_tool_calls) {
       const ok = noDanglingToolCalls(body);
       checks.push({
diff --git a/conformance/run.mjs b/conformance/run.mjs
index 13b9607..9fb1837 100644
--- a/conformance/run.mjs
+++ b/conformance/run.mjs
@@ -14,7 +14,7 @@ const ADAPTER_NAMES = ["typescript", "python", "go", "rust", "csharp"];
 // E9 过渡期宽容（docs/conformance-normalization-policy.md §2 E9）：ADR-003 轮内控制点 TS 先行，
 // 这些场景对非 TS 版本的行为差异判 ALLOW_DIFF 并引用 E9；TS 版结果不受影响，缺失运行时仍 INFRA。
 // 复查日期 2026-11-18：届时五版应同步完毕，本清单清空。
-const E9_TS_FIRST_PREFIXES = ["SC-005", "SC-006", "SC-007", "SC-008", "SC-009", "SC-010"];
+const E9_TS_FIRST_PREFIXES = ["SC-005", "SC-006", "SC-007", "SC-008", "SC-009", "SC-010", "SC-011"];
 const e9Allow = (scenarioId, runtime) =>
   E9_TS_FIRST_PREFIXES.some((p) => scenarioId.startsWith(p)) && runtime !== "typescript"
     ? "E9（ADR-003 TS 先行，复查 2026-11-18）"
```

### B-REQ-4（2026-10-25）—— package.json test 脚本追加 B 的测试文件
- 需求：`npm test` 的文件清单追加 8 个 B 轨测试文件（diff 如下）。合并前 npm test
  不含它们，B 的测试用 `node --test test/subagent*.test.ts` 直跑（已全部通过）。
- 原因：package.json 不在 B 所有权矩阵内。
- 绕过：直跑单文件。
主线程回复：接受（2026-10-25，I3 已注册）。合并后全量 npm test 覆盖 B 轨 41 例，368/368 预期。

```diff
diff --git a/impls/typescript/package.json b/impls/typescript/package.json
index 697b858..81664b0 100644
--- a/impls/typescript/package.json
+++ b/impls/typescript/package.json
@@ -13,7 +13,7 @@
   "scripts": {
     "start": "node bin/tcode.js",
     "check": "tsc --noEmit",
-    "test": "node --test --test-concurrency=1 test/automation.test.ts test/session-cwd.test.ts test/persist.test.ts test/edit.test.ts test/context.test.ts test/registry.test.ts test/netguard.test.ts test/events.test.ts test/eventsjsonl.test.ts test/ablation.test.ts test/middleware.test.ts test/limits.test.ts test/loop.test.ts test/toolargs.test.ts test/compact.test.ts test/approval.test.ts test/write-trust.test.ts test/atrefs.test.ts test/signal.test.ts test/pathguard.test.ts test/bash-timeout.test.ts test/planmode.test.ts test/patch.test.ts test/diff.test.ts test/retry.test.ts test/systemprompt.test.ts test/web.test.mjs test/web-mcp.test.mjs test/web-model.test.mjs test/web-context.test.mjs test/web-projects.test.mjs test/web-profiles.test.mjs test/web-git.test.mjs test/web-automation.test.mjs",
+    "test": "node --test --test-concurrency=1 test/automation.test.ts test/session-cwd.test.ts test/persist.test.ts test/edit.test.ts test/context.test.ts test/registry.test.ts test/netguard.test.ts test/events.test.ts test/eventsjsonl.test.ts test/ablation.test.ts test/middleware.test.ts test/limits.test.ts test/loop.test.ts test/toolargs.test.ts test/compact.test.ts test/approval.test.ts test/write-trust.test.ts test/atrefs.test.ts test/signal.test.ts test/pathguard.test.ts test/bash-timeout.test.ts test/planmode.test.ts test/patch.test.ts test/diff.test.ts test/retry.test.ts test/systemprompt.test.ts test/subagent.test.ts test/subagent-context.test.ts test/subagent-permission.test.ts test/subagent-budget.test.ts test/subagent-cancel.test.ts test/subagent-parallel.test.ts test/subagent-result.test.ts test/subagent-events.test.ts test/web.test.mjs test/web-mcp.test.mjs test/web-model.test.mjs test/web-context.test.mjs test/web-projects.test.mjs test/web-profiles.test.mjs test/web-git.test.mjs test/web-automation.test.mjs",
     "test:web": "node --test test/web.test.mjs test/web-mcp.test.mjs test/web-model.test.mjs test/web-context.test.mjs test/web-projects.test.mjs test/web-profiles.test.mjs test/web-git.test.mjs test/web-automation.test.mjs",
     "test:ui": "node --test test/web-ui.test.mjs",
     "smoke": "node test/smoke.mjs"
```
