# Python（pcode）移植映射表（A0）

> 目标：Python 版达到 TS 参考实现的 ADR-003 能力线（five-lang-sync.md 六条规则全部落地），
> 并通过 conformance SC-005～SC-010。TS 侧以 `v06-base`（含第 0 阶段契约）为准。
> 规则编号来源：`specs/`（agent-loop / context / session-turn / permission / event 各 md）
> 与 `docs/arch-refactor/five-lang-sync.md` 的待同步规则表。
>
> 状态图例：✅ 基线已达 TS 同构 ｜ 🔧 A<n> 本周期移植（含对应规则编号）｜ 🚫 登记偏差不移植

## 一、规则级映射（five-lang-sync 六条 + v0.6 增补）

| 规则编号 | 规则摘要 | TS 落点 | Python 落点 | 状态 |
| --- | --- | --- | --- | --- |
| permission R2/R3b | scoped 第四态：进程内 `Set<grantKey>` 会话记忆；复合 shell 命令不可 scoped | `src/core/permission.ts`、`src/plugins/tools/bash.ts#grantKey`、`src/shell/repl.ts` | `pcode/core/permission.py`、`pcode/plugins/tools/bash.py#grant_key`、`pcode/shell/repl.py` | 🔧 A6 |
| session-turn | 逐条落盘 + 加载断尾修复（轮内与加载复用同一修复函数） | `src/core/repair.ts`、`src/core/session.ts#load/checkpoint`、`src/core/turn.ts#onMessage` | `pcode/core/repair.py`（新）、`pcode/core/session.py`、`pcode/core/turn.py` | 🔧 A3 |
| event R8 | 断尾占位文案家族统一「（用户中止，未执行）」（ts 长文案为其登记偏差） | `src/core/repair.ts` | `pcode/core/repair.py` | 🔧 A3（沿用家族文本，SC-010 三案文本任一可过） |
| agent-loop R9 | 中间件管线：planMode → 用户中间件 → permission（权限固定最内层，组合时断言）+ beforeModel/afterModel/wrapToolCall 洋葱 | `src/core/middleware.ts`、`src/core/agentloop.ts` | `pcode/core/middleware.py`（新）、`pcode/core/agent_loop.py` | 🔧 A4 |
| context 触发点+摘要输入 | 治理挂轮前 + 每次模型调用前（清理→压缩→裁剪；摘要输入含工具名/参数 200/结果 300）；同轮最多压缩 2 次 | `src/core/governance.ts`、`src/core/compact.ts`、`src/core/turn.ts` | `pcode/core/governance.py`（新）、`pcode/core/compact.py`、`pcode/core/turn.py` | 🔧 A5 |
| agent-loop R2 | 上限可配（TurnDeps.maxRounds / config.maxToolRounds，缺省 40）+ 触发先发 limit 事件 + 强制总结调用前 beforeModel | `src/core/agentloop.ts`、`src/kernel/config.ts` | `pcode/core/agent_loop.py`、`pcode/kernel/config.py` | 🔧 A2（beforeModel 接线随 A4 落地） |
| event JSONL R10–R13 | exec 壳 `--events-jsonl`：行 = AgentEvent 展开 + ts/session_id/depth/parent_call_id（导出字段固定在后） | `src/core/eventsjsonl.ts`、`src/main.ts` | `pcode/core/eventsjsonl.py`（新）、`pcode/__main__.py` | 🔧 A7 |
| agent-loop R4 | 工具参数校验：非法 JSON 不再静默变 `{}`；`finish_reason=length` 视为截断不执行 | `src/core/toolargs.ts`、`src/core/agentloop.ts`、`src/providers/*.ts#finishReason` | `pcode/core/toolargs.py`（新）、`pcode/core/agent_loop.py`、`pcode/providers/*.py` | 🔧 A1 |

## 二、文件级映射（ADR-003 能力线相关）

| TS 文件（impls/typescript/src） | Python 文件（impls/python/pcode） | 承载规则 | 状态 |
| --- | --- | --- | --- |
| `kernel/types.ts` | `kernel/types.py` | AgentEvent 词汇表（10+3 事件）、FinishReason、ToolErrorKind | 🔧 A1/A2/A5 补 FinishReason、tool_error/context_edit/limit 事件 |
| `kernel/config.ts` | `kernel/config.py` | maxToolRounds、消融开关（ablation） | 🔧 A2/A5 |
| `kernel/registry.ts` | `kernel/registry.py` | toSchemas | ✅ |
| `kernel/plugin.ts` | `kernel/plugin.py` | ToolDef（grantKey 声明随 A6 增补） | 🔧 A6 |
| `kernel/app.ts` | `kernel/app.py` | App 装配（mcpTools 缺口登记，见 A8） | ✅（A8 之前） |
| `core/agentloop.ts` | `core/agent_loop.py` | agent-loop R2/R4/R9 | 🔧 A1–A6 |
| `core/turn.ts` | `core/turn.py` | turn 编排、事件生产者、治理两入口 | 🔧 A3/A4/A5 |
| `core/middleware.ts` | `core/middleware.py` | agent-loop R9 | 🔧 A4（新文件） |
| `core/toolargs.ts` | `core/toolargs.py` | agent-loop R4 | 🔧 A1（新文件） |
| `core/governance.ts` | `core/governance.py` | context 本质约束 1 + R1/R3 | 🔧 A5（新文件） |
| `core/compact.ts` | `core/compact.py` | context R3、摘要输入（ARGS_CLIP=200 / RESULT_CLIP=300） | 🔧 A5 |
| `core/trim.ts` | `core/trim.py` | context R1 估算口径 / R3 裁剪 | ✅ |
| `core/repair.ts` | `core/repair.py` | event R8、session-turn | 🔧 A3（新文件） |
| `core/session.ts` | `core/session.py` | session-turn（checkpoint / load 修复 / currentId） | 🔧 A3；桌面侧 activity/webgit 行不移植（Python 无 web 壳） |
| `core/permission.ts` | `core/permission.py` | permission R2/R3b | 🔧 A6 |
| `core/eventsjsonl.ts` | `core/eventsjsonl.py` | event JSONL R10–R13 | 🔧 A7（新文件） |
| `core/limits.ts` | — | 可选 toolCallLimitMiddleware（TS 侧也无默认调用方） | 🚫 暂不移植：无消费方（TS 默认不注册），需要时随 A4 的中间件形态补 |
| `core/atrefs.ts` | `core/atrefs.py` | @引用 | ✅ |
| `core/systemprompt.ts` | `core/systemprompt.py` | Skill 索引（A9） | ✅（基线已达：目录不可读 stderr 警告跳过不崩、.md 首行描述截 60 字、边界自检；差异仅两处次要形状——TS 额外跳过符号链接技能目录、索引行用绝对路径而 py 用 `目录名/文件名`） |
| `core/mcp.ts`、`core/mcp_catalog.ts` | — | MCP 桥接 | 🚫 A8（P1）本轮未做：无一致性场景挂钩且工期让位 A1–A7，如实登记；需要时按 TS 形状补 `mcp__<server>__<tool>` 桥接与审批闸 |
| `core/subagent.types.ts` | — | 子智能体类型（B 冻结） | 🚫 A10/ADR-005：实现范围仅 TS，Python 登记 ALLOW_DIFF |
| `core/automation.ts`、`core/limconfig*` | — | 自动化任务/web 专属 | 🚫 Python 无 web 壳，不在 ADR-003 能力线内 |
| `providers/openai.ts` | `providers/openai.py` | provider R：finishReason 归一化映射 | 🔧 A1 |
| `providers/anthropic.ts` | `providers/anthropic.py` | provider R：stop_reason → finishReason | 🔧 A1 |
| `providers/sse.ts`、`retry.ts` | `providers/sse.py`、`retry.py` | SSE/重试 | ✅ |
| `providers/models.ts`、`kernel/keyring.ts` | — | 模型档案/钥匙串（web 壳配套） | 🚫 Python 无 web 壳 |
| `shell/repl.ts` | `shell/repl.py` | 权限 UI 四档文案（R7） | 🔧 A6 |
| `shell/web*.ts` | — | web 工作台 | 🚫 不在 Python 能力线 |
| `main.ts` | `__main__.py` | exec/repl 装配、--events-jsonl | 🔧 A7 |
| `plugins/tools/*` | `plugins/tools/*` | 工具族（grantKey 随 A6 增补 bash） | 🔧 A6 |
| `plugins/commands/memory.ts` | — | 长期记忆加固 | 🚫 B10（TS 侧 P2，Python 不越权跟进） |

## 三、登记偏差（不移植、不新增实现）

| 偏差 | 说明 |
| --- | --- |
| Python 无轮中取消（A10） | 同步阻塞模型：中止=KeyboardInterrupt 进程级；沿用 event.md 允许偏差表与 repl 已知局限文档，不新增 AbortSignal 机制 |
| 事件载体类名 `ToolCallEvent` | 避让线格式 ToolCall TypedDict 撞名（event.md 允许偏差表在案） |
| compact/trimmed 字段 `saved_tokens` | snake_case 随语言惯用（event.md 允许偏差表在案）；JSONL 导出时按 dataclass 字段名展开 |
| ccode DRIFT/INFRA | 预构建产物崩溃（baseline F2），与本移植无关 |
| conformance SC-005~010 非 TS 标 ALLOW_DIFF | runner E9 过渡政策标签；验收看 python 行逐条 check ok=true 且与 TS canonical 一致 |

## 四、适配器缺口（所有权在外，走集成请求）

| 缺口 | 影响 | 去向 |
| --- | --- | --- |
| `conformance/adapters/python.mjs` 未映射 `max_tool_rounds` → `PCODE_MAX_TOOL_ROUNDS`（TS 侧已映射 `TCODE_MAX_TOOL_ROUNDS`） | SC-009 python 行唯一失败 check 即此：第 3 请求仍带 tools（实现入口 A2 已落地，`PCODE_MAX_TOOL_ROUNDS` 单测锁定） | `docs/integration-requests/A.md` A-REQ-1 |
| conformance 未采集 `--events-jsonl` 产物（A7 无场景级断言通道） | A7 行格式对齐靠单测逐字段锁定 + exec 端到端抽查 | 单测锁定 + 日报说明 |

## 五、A1–A7 落地结果（2026-10-25 收尾）

| 任务 | 提交 | 一致性场景 python 行 |
| --- | --- | --- |
| A0 映射表 | 171b0b6 | — |
| A1 工具参数校验 | ed1e4bf | SC-006 / SC-007 PASS |
| A2 轮次上限可配 + limit 事件 | f51da26 | SC-009 待适配器映射（A-REQ-1） |
| A3 逐条落盘 + 加载修复 | 66414f1 | SC-010 PASS |
| A4 中间件管线 | ed8b564 | （SC-005/009 行为底座） |
| A5 轮内治理 | 4037ff5 | SC-005 PASS |
| A6 scoped 第四态 | b160806 | SC-008A / SC-008B PASS |
| A7 --events-jsonl | d934da0 | （无场景通道，单测 + 端到端锁定） |
